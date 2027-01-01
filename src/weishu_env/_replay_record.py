"""Verify a complete weishu-replay/1 against a caller-owned, pinned session."""

from __future__ import annotations

import re

from .actions import legal_actions
from .catalog import OpeningCatalog
from .rules._bundle import RuleError, encode, fingerprint, is_digest
from .scene import SceneProjector
from .session import Session, SessionError
from .viewer_maps import select_map
from .viewer_rules import ViewerError, opening_draw

_FIELDS = {
    "format",
    "policy",
    "style",
    "start",
    "moves",
    "result",
    "engine",
    "rules",
    "receipts",
    "finish",
    "sha256",
}
_START = {"mode", "band", "bands", "drawSeed", "maps", "map", "seed", "requestedSeed"}


class InvalidReplay(ValueError):
    """step is None for file errors, 0 for reset, and 1-based for moves."""

    def __init__(self, code: str, message: str, step: int | None = None):
        self.code = code
        self.step = step
        super().__init__(message)


def _uint32(value):
    return type(value) is int and 0 <= value < 2**32


def _check_document(doc: dict, sim: Session | None) -> None:
    if type(doc) is not dict or doc.keys() != _FIELDS or doc["format"] != "weishu-replay/1":
        raise InvalidReplay("invalid_format", "需要字段完整的 weishu-replay/1 原局。")
    try:
        size = len(encode(doc))
    except RuleError as exc:
        raise InvalidReplay("invalid_format", "原局必须是有效的 UTF-8 JSON。") from exc
    if size > 256 * 1024:
        raise InvalidReplay("too_large", "原局文件超过 256 KiB。")
    if fingerprint({k: v for k, v in doc.items() if k != "sha256"}) != doc["sha256"]:
        raise InvalidReplay("digest_mismatch", "原局文件摘要不一致。")
    if not all(is_digest(doc[key]) for key in ("engine", "rules", "finish")):
        raise InvalidReplay("invalid_format", "内核、规则与结算摘要须为 64 位小写十六进制。")
    if sim is not None and (
        doc["engine"] != sim.engine_sha256 or doc["rules"] != sim.rules_version
    ):
        raise InvalidReplay("version_mismatch", "当前内核或规则版本与原局不符。")
    if not (
        isinstance(doc["policy"], str)
        and re.fullmatch("[a-zA-Z0-9_-]{1,36}", doc["policy"])
        and isinstance(doc["style"], str)
        and re.fullmatch("[a-z0-9_-]{1,32}", doc["style"])
    ):
        raise InvalidReplay("invalid_format", "策略标识或配置名不符合原局协议。")
    moves, receipts = doc["moves"], doc["receipts"]
    if type(moves) is not list or not 1 <= len(moves) <= 800:
        raise InvalidReplay("invalid_moves", "原局应包含 1 至 800 步操作。")
    if type(receipts) is not list or len(receipts) != len(moves) + 1:
        raise InvalidReplay("receipt_mismatch", "必须提供初始回执和每一步的回执。")


def _reset(start: dict, sim: Session) -> dict:
    if type(start) is not dict or start.keys() != _START:
        raise InvalidReplay("invalid_start", "原局的起点字段不符。", 0)
    mode, pool, draw = start["mode"], start["bands"], start["drawSeed"]
    catalog = OpeningCatalog(sim.data_dir)
    if not isinstance(mode, str) or catalog.modes.get(mode, {}).get("type") != "SINGLE":
        raise InvalidReplay("invalid_start", "当前规则不支持该单人模式。", 0)
    available = set(catalog.resolve(None, mode))
    if not (
        type(pool) is list
        and pool
        and all(isinstance(band, str) and band in available for band in pool)
        and len(set(pool)) == len(pool)
        and (draw is None if len(pool) == 1 else _uint32(draw))
    ):
        raise InvalidReplay("invalid_start", "开局池或开局签号无效。", 0)
    band = pool[0] if draw is None else opening_draw(pool, draw)["band"]
    if band != start["band"]:
        raise InvalidReplay("invalid_start", "开局与抽签结果不一致。", 0)

    maps, requested, actual = start["maps"], start["requestedSeed"], start["seed"]
    if not (
        _uint32(requested)
        and _uint32(actual)
        and isinstance(start["map"], str)
        and type(maps) is list
        and all(isinstance(key, str) and key for key in maps)
        and maps == sorted(set(maps))
    ):
        raise InvalidReplay("invalid_start", "地图池或对局种子无效。", 0)
    # Reproduce the first matching reset, including fixed maps and uint32 wraparound.
    try:
        selection = select_map(
            sim,
            mode,
            requested,
            maps[0] if len(maps) == 1 else None,
            maps if len(maps) > 1 else None,
        )
    except ViewerError as exc:
        raise InvalidReplay("invalid_start", str(exc), 0) from exc
    if (selection["seed"] if selection else requested) != actual:
        raise InvalidReplay("invalid_start", "实际种子与原局选图结果不一致。", 0)
    view = sim.reset(mode, actual)
    if view["observation"]["map"] != start["map"]:
        raise InvalidReplay("invalid_start", "实际地图与原局不一致。", 0)
    return view


def _check_move(row, view, band, step):
    if view["done"]:
        raise InvalidReplay("extra_action", "原局结算后仍有操作。", step)
    if not (
        type(row) is list
        and len(row) == 3
        and isinstance(row[0], str)
        and type(row[1]) is int
        and type(row[2]) is list
    ):
        raise InvalidReplay("invalid_step", "每步应依次填写阶段、整数轮次和动作数组。", step)
    phase, round_no, action = row
    if phase != view["phase"]:
        raise InvalidReplay("phase_mismatch", "操作阶段与复演不一致。", step)
    if round_no != view["round"]:
        raise InvalidReplay("round_mismatch", "操作轮次与复演不一致。", step)
    if phase == "band" and action != ["pickBand", band]:
        raise InvalidReplay("illegal_action", "选开局动作与原局起点不符。", step)
    # Python equality alone treats False, 0 and 0.0 as interchangeable, even nested.
    for option in legal_actions(view):
        if option == action and encode(option, canonical=True) == encode(action, canonical=True):
            return option
    raise InvalidReplay("illegal_action", "操作不在当前合法候选中。", step)


def _check_result(doc: dict, sim: Session, view: dict, step: int) -> None:
    if not view["done"]:
        raise InvalidReplay("incomplete", "操作已用完，原局尚未结算。", step)
    result = view["result"]
    if (
        result["seed"] != doc["start"]["seed"]
        or result["players"][0]["bandId"] != doc["start"]["band"]
        or fingerprint(result) != doc["finish"]
    ):
        raise InvalidReplay("finish_mismatch", "原生结算与原局不一致。", step)
    projected = SceneProjector(sim.data_dir).project(view)["result"]
    public = {
        key: int(v) if isinstance(v, float) and v.is_integer() else v
        for key, v in projected.items()
        if key != "reason_label"
    }
    if encode(public, canonical=True) != encode(doc["result"], canonical=True):
        raise InvalidReplay("result_mismatch", "公开结算与原局不一致。", step)


def verify_replay(doc: dict, sim: Session) -> dict:
    """Reset an exclusive session and return its terminal view after all checks pass."""
    step = None
    try:
        _check_document(doc, sim)
        step = 0
        view = _reset(doc["start"], sim)
        if sim.receipt(view) != doc["receipts"][0]:
            raise InvalidReplay("receipt_mismatch", "初始回执与原局不一致。", 0)
        picked = False
        for step, row in enumerate(doc["moves"], 1):
            action = _check_move(row, view, doc["start"]["band"], step)
            if action[0] == "pickBand":
                if picked or view["phase"] != "band":
                    raise InvalidReplay("illegal_action", "只能在选开局阶段选择一次开局。", step)
                picked = True
            view = sim.step(view, action)
            if sim.receipt(view) != doc["receipts"][step]:
                raise InvalidReplay("receipt_mismatch", "操作后的回执与原局不一致。", step)
        if not picked:
            raise InvalidReplay("incomplete", "原局缺少选开局操作。", step)
        _check_result(doc, sim, view, step)
        return view
    except (SessionError, RuleError) as exc:
        raise InvalidReplay("engine_error", "本机内核或规则无法完成复演。", step) from exc
