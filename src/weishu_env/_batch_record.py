"""Check one detailed run_batch episode against its batch and a pinned session."""

from __future__ import annotations

import gzip
import json
import re
import zlib
from pathlib import Path

from ._record_input import MAX_BYTES, BadRecord, _object, _strict, load_record
from .actions import legal_actions
from .catalog import OpeningCatalog
from .dataset import DatasetError, TrajectoryDataset
from .encoding import OBSERVATION_VERSION
from .gym_env import terminal_outcome
from .rules._bundle import encode
from .session import EngineRejected, Session, SessionError


def _file(path):
    if path.is_symlink() or path.is_junction():
        raise BadRecord("invalid_path", "单局材料不能使用链接。")
    if not path.is_file():
        raise BadRecord("missing_source", f"缺少原始批次中的 {path.name}。", unknown=True)
    if path.stat().st_size > MAX_BYTES:
        raise BadRecord("size_limit", "单局材料超过 256 MiB。", unknown=True)
    return path


def _read_row(stream, step):
    raw = stream.readline(MAX_BYTES - stream.tell() + 1)
    if stream.tell() > MAX_BYTES:
        raise BadRecord("size_limit", "单局事件解压后超过 256 MiB。", unknown=True)
    if not raw:
        raise BadRecord("missing_event", "单局事件提前结束。", step=step)
    row = json.loads(raw.decode("utf-8"), object_pairs_hook=_object)
    _strict(row)
    if not isinstance(row, dict):
        raise BadRecord("invalid_event", "每条事件须为一个 JSON 对象。", step=step)
    return row


def _same(left, right):
    return encode(left, canonical=True) == encode(right, canonical=True)


def _check_view(row, view, step):
    if view["done"] or any(
        not _same(row[key], view["legal" if key == "menu" else key])
        for key in ("phase", "round", "seat", "menu", "observation")
    ):
        raise BadRecord("observation_mismatch", "原始观测或菜单与复演不符。", step=step)


def _replay(stream, batch, ep, sim, checkpoint):
    events = checkpoint["events"]
    if type(ep.steps) is not int or len(events) != ep.steps + 1:
        raise BadRecord("checkpoint_mismatch", "检查点事件数与采集报告不符。")
    players = events[0]["request"].get("players")
    view = sim.reset(batch.mode, ep.seed, players=players)
    if sim.receipt(view) != events[0]["receipt"]:
        raise BadRecord("receipt_mismatch", "初始回执与检查点不符。", step=0)
    peak = 0
    for step in range(1, ep.steps + 1):
        row = _read_row(stream, step)
        if row["type"] != "decision" or not _same(row["step"], step - 1):
            raise BadRecord("invalid_event", "决策事件编号不连续。", step=step)
        _check_view(row, view, step)
        options = legal_actions(view, allowed_bands=batch.bands)
        peak = max(peak, len(options))
        index = row["action_index"]
        if not (
            type(index) is int
            and 0 <= index < len(options)
            and _same(row["action"], options[index])
            and _same(row["action"], events[step]["request"]["action"])
        ):
            raise BadRecord("illegal_action", "动作、合法候选下标与检查点不一致。", step=step)
        before = view
        view = sim.step(before, options[index])
        if sim.receipt(view) != events[step]["receipt"]:
            raise BadRecord("receipt_mismatch", "动作后回执与检查点不符。", step=step)
        if row["reward"] != terminal_outcome(before, options[index], view):
            raise BadRecord("reward_mismatch", "奖励与标准采集结果不符。", step=step)

    boundary = _read_row(stream, ep.steps)
    if stream.read(1) or boundary["type"] != ("terminal" if view["done"] else "truncated"):
        raise BadRecord("invalid_boundary", "终止或截断边界不符。", step=ep.steps)
    if view["done"]:
        if not _same(boundary["result"], view["result"]):
            raise BadRecord("result_mismatch", "事件结算与复演不符。", step=ep.steps)
    else:
        _check_view(boundary, view, ep.steps)
    if not _same(sim.checkpoint(view), checkpoint):
        raise BadRecord("checkpoint_mismatch", "检查点与复演产生的完整请求和回执不符。")
    # Only allocate feature rows for candidates actually observed. The untrusted
    # advertised padding width can be much larger than any real menu.
    if peak != ep.max_candidates:
        raise BadRecord("batch_mismatch", "最大候选数与复演不符。")
    batch.max_actions = peak
    return view


def verify_episode(folder: Path, sim: Session, checkpoint: dict) -> dict:
    """Never use a path from the manifest or run a recorded policy."""
    if folder.resolve() != folder or not re.fullmatch(r"episode-[0-9]{5,}", folder.name):
        raise BadRecord("invalid_path", "请使用原批次中的标准单局目录。")
    try:
        manifest = load_record(_file(folder.parent / "manifest.json"))
        summary = load_record(_file(folder / "summary.json"))
        if manifest["config"]["record"] is False and summary["recorded"] is False:
            raise BadRecord(
                "not_recorded", "本局未开启详细记录。可单独复演 checkpoint.json。", unknown=True
            )
        if manifest["schema"] != 1 or manifest["observation"] != OBSERVATION_VERSION:
            raise BadRecord("unsupported_version", "暂不支持该批次或观测版本。", unknown=True)
        load_record(_file(folder.parent / "report.json"))
        _file(folder / "checkpoint.json")
        events_path = _file(folder / "events.jsonl.gz")
        batch = TrajectoryDataset(
            folder.parent, rules_version=sim.rules_version, engine_sha256=sim.engine_sha256
        )
        ep = next((item for item in batch.episodes if item.directory == folder.name), None)
        if ep is None or ep.receipt_digest != checkpoint["digest"]:
            raise BadRecord("batch_mismatch", "单局或其检查点与原批次报告不符。")
        if OpeningCatalog(sim.data_dir).resolve(batch.bands, batch.mode) != batch.bands:
            raise BadRecord("batch_mismatch", "开局池未使用当前规则中的开局编号。")
        with gzip.open(events_path, "rb") as stream:
            view = _replay(stream, batch, ep, sim, checkpoint)
        # Exhaust the selected episode, including compressed digest, labels, final
        # boundary and totals. No sibling episode file needs to be opened.
        for _ in batch.iter_episode(ep):
            pass
        return view
    except BadRecord:
        raise
    except (DatasetError, EngineRejected) as exc:
        raise BadRecord("batch_mismatch", "单局采集材料与批次记录或模拟器不一致。") from exc
    except (
        gzip.BadGzipFile,
        EOFError,
        zlib.error,
        ValueError,
        KeyError,
        TypeError,
        IndexError,
        AttributeError,
        OverflowError,
    ) as exc:
        raise BadRecord("invalid_episode", "单局采集材料格式错误或已损坏。") from exc
    except (OSError, SessionError) as exc:
        raise BadRecord("missing_source", "无法读取原始单局材料或复演。", unknown=True) from exc
