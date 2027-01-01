"""Read-only, headless action validation against a trusted local simulator.

validate_record returns a JSON-ready report and a separate replayable projection.
No strategy evaluation, reward assignment, simulator path or plugin comes from a file.
"""

from __future__ import annotations

import gzip
import json
import re
import zlib
from copy import deepcopy
from pathlib import Path

from ._record_input import (
    REPLAY,
    SEQUENCE,
    SESSION,
    TRACE,
    TREE,
    BadRecord,
    load_record,
    simple_tree,
)
from .actions import legal_actions
from .catalog import OpeningCatalog
from .compatibility import check_compatibility
from .dataset_validation import validate_dataset
from .policy import CoveragePolicy
from .preferences import preference_players, validate_preferences
from .rollout import replay_engine
from .rules._bundle import SEASON, is_digest
from .session import EngineRejected, ReplayError, Session, SessionError

__all__ = ["check_compatibility", "validate_dataset", "validate_record"]


def _report(
    status, *, cleaned=None, steps=0, rejected=0, skipped=0, complete=None, issues=None, **extra
):
    return dict(
        status=status,
        valid=status == "valid",
        complete=complete,
        kept_steps=steps,
        rejected_steps=rejected,
        skipped_steps=skipped,
        issues=issues or [],
        cleaned=cleaned,
        **extra,
    )


def _check(value, code, message, **where):
    if not value:
        raise BadRecord(code, message, **where)


def _wire(obj):
    return json.dumps(
        obj, ensure_ascii=False, sort_keys=True, allow_nan=False, separators=(",", ":")
    )


def _same(a, b):
    # Browser exports turn 4.0 into 4. Preserve boolean semantics.
    if isinstance(a, dict) and isinstance(b, dict):
        return a.keys() == b.keys() and all(_same(v, b[k]) for k, v in a.items())
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b))
    return (
        type(a) is type(b)
        and a == b
        or type(a) in (int, float)
        and type(b) in (int, float)
        and a == b
    )


def _act(sim, view, action, pool=None):
    _check(not view["done"], "after_terminal", "结算后不能继续操作")
    _check(
        isinstance(action, list) and action and isinstance(action[0], str),
        "invalid_action",
        "需要以动词开头的完整动作数组",
    )
    # Layout requests are a special atomic engine operation, not a policy-menu index.
    try:
        if action[0] == "layout":
            _check(
                len(action) == 2
                and isinstance(action[1], dict)
                and view["phase"] == "prep"
                and view["observation"]["self"].get("canArrange"),
                "illegal_action",
                "当前不可提交整套布阵",
            )
            return sim.step(view, layout=action[1])
        for row in legal_actions(view, allowed_bands=pool):
            if row == action and _wire(row) == _wire(action):
                return sim.step(view, row)
    except EngineRejected as exc:
        raise BadRecord("engine_rejected", "内核拒绝此操作") from exc
    raise BadRecord("illegal_action", "当前局面没有该完整动作，请核对目标、参数和类型")


def _context(doc, mode, seed, players, team_share, *, schema=False):
    for key, supplied in (
        ("mode", mode),
        ("seed", seed),
        ("players", players),
        ("teamShare", team_share),
    ):
        if supplied is not None and key in doc:
            _check(
                _wire(doc[key]) == _wire(supplied), "context_conflict", f"{key} 与记录中的设置冲突"
            )
    mode = doc.get("mode", mode)
    seed = doc.get("seed", seed)
    if schema:
        # A raw list may legally omit its context. Explicit null is not a valid seed.
        if mode is None and "mode" not in doc:
            mode = "unspecified"
        if seed is None and "seed" not in doc:
            seed = 0
    elif mode is None or seed is None:
        raise BadRecord("missing_context", "未提供开局模式和实际种子，无法复算", unknown=True)
    _check(
        isinstance(mode, str) and mode and type(seed) is int and 0 <= seed < 2**32,
        "invalid_start",
        "mode 应为模式名，seed 应为 32 位无符号整数",
    )
    players = doc.get("players", players)
    team_share = doc.get("teamShare", team_share)
    _check(
        players is None
        or (isinstance(players, list) and len(players) == 1 and isinstance(players[0], dict)),
        "invalid_start",
        "需要单人玩家配置数组",
    )
    _check(
        team_share is None or type(team_share) in (float, int),
        "invalid_start",
        "teamShare 应为数值",
    )
    start = {"format": TRACE, "mode": mode, "seed": seed}
    if players is not None:
        start["players"] = players
    if team_share is not None:
        start["teamShare"] = team_share
    return start


def _reset(sim, start):
    try:
        return sim.reset(
            start["mode"],
            start["seed"],
            players=start.get("players"),
            team_share=start.get("teamShare"),
        )
    except EngineRejected as exc:
        raise BadRecord("invalid_start", "内核拒绝开局参数", step=0) from exc


def _linear(doc, sim, start, band):
    actions = doc.get("actions")
    _check(isinstance(actions, list), "invalid_record", "缺少 actions 动作数组")
    seq = doc.get("format") == SEQUENCE
    auto = []
    if seq:
        from .viewer_trial import _check_action, valid_name

        _check(
            doc.get("kind") == "sequence"
            and doc.keys() <= {"format", "kind", "name", "control", "actions"}
            and valid_name(doc.get("name"))
            and doc.get("control", "play") in ("play", "all")
            and 1 <= len(actions) <= 1024,
            "invalid_sequence",
            "只接收标准的静态 sequence 操作文件",
        )
        if not band:
            raise BadRecord("missing_context", "操作序列还需指定开局 band", unknown=True)
        (opening,) = OpeningCatalog(sim.data_dir).resolve([band], start["mode"])
        policy = CoveragePolicy(opening)
    view = _reset(sim, start)
    kept = []
    # Run the automatic band decision even when the final user step led into it.
    for i in range(1, len(actions) + 2):
        if seq:
            while not view["done"] and (
                view["phase"] == "band"
                or (
                    doc.get("control", "play") == "play"
                    and i == 1
                    and view["phase"] in {"bond", "info", "diy"}
                )
            ):
                _check(len(auto) < 32, "invalid_start", "开局阶段没有完成")
                chosen = policy.choose(view["observation"], view["phase"], legal_actions(view))
                view = _act(sim, view, chosen)
                kept.append(chosen)
                auto.append(len(kept))
        if i > len(actions):
            break
        action = actions[i - 1]
        try:
            if seq:
                _check(
                    _check_action(action), "invalid_action", "操作序列参数不符，开局策略由设置指定"
                )
            view = _act(sim, view, action)
        except BadRecord as exc:
            issue = dict(exc.issue, step=i, action=action, phase=view["phase"], round=view["round"])
            return _report(
                "invalid",
                cleaned=dict(start, actions=kept),
                steps=i - 1,
                rejected=1,
                skipped=len(actions) - i,
                complete=False,
                issues=[issue],
                setup_steps=auto,
            )
        kept.append(action)
    return _report(
        "valid",
        cleaned=dict(start, actions=kept),
        steps=len(actions),
        complete=view["done"],
        setup_steps=auto,
    )


def _export(doc, *, schema=False):
    from ._tree_schema import TreeError, check_tree

    try:
        check_tree(doc, defer_actions=not schema)
    except TreeError as exc:
        raise BadRecord("invalid_tree", str(exc), node=exc.node, route=exc.route) from exc
    routes = {r["id"]: r for r in doc["routes"]}
    base = next(r["settings"] for r in routes.values() if r["base"] is None)
    for route in routes.values():
        settings = route["settings"]
        for k in ("mode", "seed", "engineVersion", "ruleVersion", "preferences", "bandPool"):
            _check(
                _same(settings.get(k), base.get(k)),
                "inconsistent_start",
                f"路线的 {k} 与根路线不一致",
                route=route["id"],
            )
    pool = base.get("bandPool")
    _check(
        pool is None
        or (
            isinstance(pool, list)
            and pool
            and all(isinstance(b, str) for b in pool)
            and len(set(pool)) == len(pool)
            and all(r["settings"]["band"] in pool for r in routes.values())
        ),
        "invalid_pool",
        "开局池与路线不一致",
    )
    return base, routes


_FRAME_FIELDS = (
    "index",
    "round",
    "phase",
    "done",
    "seat",
    "mode",
    "map",
    "funds",
    "lp",
    "pending_funds",
    "shop_level",
    "shop_frozen",
    "free_refreshes",
    "refresh_price",
    "upgrade_price",
    "deploy_cap",
    "command_cost",
    "disabled_bond_ids",
    "disabled_bonds",
    "mode_inactive_bond_ids",
    "bond_choice_groups",
    "round_gained",
    "choices",
    "tiles",
    "last_battle",
    "uses_left",
    "board",
    "hand",
    "temp",
    "shop",
    "offer",
    "bonds",
    "result",
    "actionCount",
)


def _frame(node, view, projector, previous, pool, chosen, tips):
    action = node["action"]
    raw = node["frame"]
    kind = action[0] if action else "root"
    _check(
        node["kind"] == kind and node["round"] == (previous or view)["round"],
        "edge_mismatch",
        "入边动词或操作前回合不符",
    )
    frame = projector.project(view, action=action, previous=previous)
    frame["index"] = node["depth"]
    if "actionCount" in raw:
        frame["actionCount"] = len(legal_actions(view, allowed_bands=pool))
    for k in _FRAME_FIELDS:
        if k not in raw:
            continue
        value = raw[k]
        if k in ("shop", "offer") and isinstance(value, list):
            # Presentation-only overlays are added by the client-facing view layer.
            value = [
                {x: y for x, y in card.items() if x not in ("selectable", "promotes")}
                if isinstance(card, dict)
                else card
                for card in value
            ]
        _check(_same(frame.get(k), value), "frame_mismatch", f"复算与导出帧的 {k} 不符", field=k)
    if tip := tips.get(node["id"]):
        settings = tip["settings"]
        result = view.get("result") or {}
        for k, actual in (
            ("done", view["done"]),
            ("outcome", result.get("reason")),
            ("victory", result.get("victory")),
            ("band", chosen),
        ):
            if k in settings and (k != "band" or chosen is not None):
                _check(_same(settings[k], actual), "route_mismatch", f"路线末端 {k} 不符", field=k)
    return frame


def _tree(doc, sim, start, shape, routes, pool):
    root, nodes = shape
    projector = None
    tips = {}
    view = _reset(sim, start)
    if routes:
        from .scene import SceneProjector

        projector = SceneProjector(sim.data_dir)
        tips = {r["tip"]: r for r in routes.values()}
        try:
            frame = _frame(nodes[root], view, projector, None, pool, None, tips)
        except BadRecord as exc:
            raise BadRecord(
                "root_mismatch",
                "起点不符，核对原玩家配置和种子。" + str(exc),
                node=root,
                step=0,
                unknown=True,
            ) from exc
    else:
        frame = None
    kept = [{"id": root, "parent": None, "action": None}]
    issues = []
    terminals = set()
    # Iterative DFS: keep a handle only while siblings remain. The last child consumes
    # its parent's cursor. This is linear in edges even for a deep common prefix.
    stack = [(root, view, frame, 0, None, 0)]
    while stack:
        parent, v, before, depth, band, index = stack.pop()
        children = nodes[parent]["children"]
        if not children:
            if v["done"]:
                terminals.add(parent)
            if v["session"]:
                sim.drop(v)
            continue
        child = children[index]
        if index + 1 < len(children):
            stack.append((parent, v, before, depth, band, index + 1))
            v = sim.clone(v)
        row = nodes[child]
        action = row.get("action")
        try:
            v = _act(sim, v, action, pool)
            if action[0] == "pickBand":
                band = action[1]
            current = _frame(row, v, projector, before, pool, band, tips) if routes else None
        except BadRecord as exc:
            issues.append(
                dict(
                    exc.issue,
                    node=child,
                    parent=parent,
                    step=depth + 1,
                    route=row.get("route"),
                    action=action,
                )
            )
            if v["session"]:
                sim.drop(v)
            continue
        kept.append({"id": child, "parent": parent, "action": action})
        stack.append((child, v, current, depth + 1, band, 0))
    kept_ids = {n["id"] for n in kept}
    tips_ok = [r["id"] for r in routes.values() if r["tip"] in kept_ids]
    leaves = len(kept_ids - {n["parent"] for n in kept})
    return _report(
        "invalid" if issues else "valid",
        cleaned=dict(start, nodes=kept),
        steps=len(kept) - 1,
        rejected=len(issues),
        skipped=len(nodes) - len(kept) - len(issues),
        complete=not issues and leaves == len(terminals),
        issues=issues,
        retained_routes=tips_ok,
        terminal_leaves=len(terminals),
        _terminal_ids=terminals,
        original_leaves=sum(not n["children"] for n in nodes.values()),
        retained_leaves=leaves,
    )


def _sealed(doc, sim, folder):
    if doc["format"] == SESSION:
        from ._validation_schema import _checkpoint

        _checkpoint(doc)
        try:
            if folder is not None:
                from ._batch_record import verify_episode

                view = verify_episode(folder, sim, doc)
            else:
                view = sim.restore(doc)
        except ReplayError as exc:
            match = re.search(r"at event (\d+)", str(exc))
            raise BadRecord(
                "checkpoint_mismatch", str(exc), event=int(match[1]) if match else None
            ) from exc
        steps = sum(e["request"]["op"] == "step" for e in doc["events"])
    else:
        from ._replay_record import InvalidReplay, verify_replay

        try:
            view = verify_replay(doc, sim)
        except InvalidReplay as exc:
            raise BadRecord(
                exc.code,
                str(exc),
                step=exc.step,
                unknown=exc.code in ("engine_error", "version_mismatch"),
            ) from exc
        steps = len(doc["moves"])
    return _report("valid", cleaned=doc, steps=steps, complete=view["done"])


def _run(
    doc,
    *,
    folder,
    mode,
    seed,
    band,
    players,
    team_share,
    executable,
    data_dir,
    selector,
    versions_dir,
    meta,
    pins,
):
    schema = meta["level"] == "schema"
    fmt = doc.get("format", TRACE)
    routes = {}
    shape = None
    pool = None
    settings = doc
    if fmt == TREE:
        settings, routes = _export(doc, schema=schema)
        shape = doc["root"], {n["id"]: n for n in doc["nodes"]}
        pool = settings.get("bandPool")
        engine, rules = settings["engineVersion"], settings["ruleVersion"]
    elif fmt == REPLAY:
        engine, rules = doc.get("engine"), doc.get("rules")
    elif fmt == SESSION:
        engine, rules = doc.get("engine_sha256"), doc.get("rules_version")
    elif fmt == TRACE:
        _check(
            doc.keys()
            <= {
                "format",
                "actions",
                "nodes",
                "mode",
                "seed",
                "players",
                "teamShare",
                "engine_sha256",
                "rules_version",
            }
            and ("actions" in doc) != ("nodes" in doc),
            "invalid_record",
            "轻量记录需要 actions 或 nodes，请核对字段",
        )
        if "nodes" in doc:
            shape = simple_tree(doc["nodes"])
        engine, rules = doc.get("engine_sha256"), doc.get("rules_version")
    elif fmt == SEQUENCE:
        _check(
            doc.get("kind") == "sequence" and "nodes" not in doc,
            "unsupported_format",
            "只校验静态动作序列，不运行模型",
        )
        engine = rules = None
    else:
        raise BadRecord("unsupported_format", "不支持的记录格式或版本", unknown=True)

    if fmt in (REPLAY, SESSION):
        _check(
            all(x is None for x in (mode, seed, band, players, team_share)),
            "context_conflict",
            "完整回放或检查点自带起点，不能覆盖开局参数",
        )
    else:
        _check(
            band is None or fmt == SEQUENCE, "context_conflict", "仅静态 sequence 文件需要外部 band"
        )
        start = _context(settings, mode, seed, players, team_share, schema=schema)
    if fmt in (TREE, SESSION, REPLAY) or "engine_sha256" in doc or "rules_version" in doc:
        _check(
            is_digest(engine) and is_digest(rules),
            "invalid_version",
            "请同时提供有效的内核和规则摘要",
        )
    meta.update(format=fmt, recorded_rules_version=rules, recorded_engine_sha256=engine)
    if schema:
        from ._validation_schema import check_schema

        steps = check_schema(doc, folder)
        return _report("valid", schema_steps=steps)
    from .rule_selector import resolve_rules

    meta["version_source"] = (
        "directory"
        if data_dir is not None
        else "explicit"
        if selector != "auto"
        else "record"
        if rules
        else "latest"
    )
    try:
        resolve = pins.resolve if pins is not None else resolve_rules
        directory = resolve(selector, data_dir=data_dir, recorded=rules, versions_dir=versions_dir)
    except (ValueError, OSError) as exc:
        code = getattr(exc, "code", "version_mismatch" if rules else "rules_unavailable")
        raise BadRecord(code, str(exc), unknown=True) from exc
    if engine:
        try:
            executable = replay_engine(engine, executable)
        except ReplayError as exc:
            raise BadRecord("engine_mismatch", str(exc), unknown=True) from exc
    try:
        runtime = Session(executable, directory)
    except ValueError as exc:
        raise BadRecord("runtime_error", f"无法加载本地规则：{exc}", unknown=True) from exc
    with runtime as sim:
        meta.update(
            rules_version=sim.rules_version, engine_sha256=sim.engine_sha256, rules_resolved=SEASON
        )
        if rules and (sim.rules_version != rules or sim.engine_sha256 != engine):
            raise BadRecord("version_mismatch", "本地规则或内核与原档不符", unknown=True)
        if pins is not None:
            pins.check(sim.data_dir, sim.rules_version, sim.executable, sim.engine_sha256)
        meta["evidence"] = (
            "episode"
            if folder is not None
            else "receipts"
            if fmt in (SESSION, REPLAY)
            else "public_frames"
            if fmt == TREE
            else "actions"
        )
        if fmt in (SESSION, REPLAY):
            return _sealed(doc, sim, folder)
        start.update(engine_sha256=sim.engine_sha256, rules_version=sim.rules_version)
        if fmt == TREE:
            if pool is not None:
                _check(
                    OpeningCatalog(sim.data_dir).resolve(pool, start["mode"]) == tuple(pool),
                    "invalid_pool",
                    "开局池需使用可用的开局 ID",
                )
            pref = validate_preferences(settings.get("preferences"), sim.data_dir)
            merged = preference_players(pref, start.get("players"))
            if merged is not None:
                start["players"] = merged
        if shape is not None:
            return _tree(doc, sim, start, shape, routes, pool)
        return _linear(doc, sim, start, band)


def _validate_record(
    source,
    *,
    mode=None,
    seed=None,
    band=None,
    players=None,
    team_share=None,
    executable=None,
    data_dir=None,
    rules="auto",
    level="legal",
    require_complete=False,
    on_error="keep_valid",
    versions_dir=None,
    _pins=None,
) -> dict:
    _options(level, on_error, require_complete, rules)
    meta = {
        "level": level,
        "on_error": on_error,
        "require_complete": require_complete,
        "rules_requested": rules,
        "rules_resolved": None,
        "version_source": None,
        "rules_version": None,
        "engine_sha256": None,
        "recorded_rules_version": None,
        "recorded_engine_sha256": None,
        "evidence": "schema" if level == "schema" else None,
    }
    result = _inspect(
        source,
        mode=mode,
        seed=seed,
        band=band,
        players=players,
        team_share=team_share,
        executable=executable,
        data_dir=data_dir,
        selector=rules,
        versions_dir=versions_dir,
        meta=meta,
        pins=_pins,
    )
    result.update(meta)
    _apply_policy(result)
    return result


def _inspect(source, **kwargs):
    try:
        folder = None
        if isinstance(source, (str, Path)):
            path = Path(source)
            if path.name == "events.jsonl.gz" or path.is_dir():
                folder = (path.parent if path.name == "events.jsonl.gz" else path).absolute()
                if not (folder / "checkpoint.json").is_file():
                    raise BadRecord(
                        "missing_context", "单局目录中缺少 checkpoint.json", unknown=True
                    )
                if path.name == "events.jsonl.gz" and not path.is_file():
                    raise BadRecord("missing_context", "未找到指定的事件文件", unknown=True)
                source = folder / "checkpoint.json"
                if (
                    path.is_dir()
                    and not re.fullmatch(r"episode-[0-9]{5,}", folder.name)
                    and not any((folder / n).exists() for n in ("summary.json", "events.jsonl.gz"))
                ):
                    folder = None
        else:
            source = deepcopy(source)
        doc = load_record(source)
        if folder is not None:
            _check(doc.get("format") == SESSION, "invalid_record", "单局的检查点格式不符")
        kwargs["players"] = deepcopy(kwargs["players"])
        report = _run(doc, folder=folder, **kwargs)
        terminal = report.pop("_terminal_ids", None)
        if terminal is not None and kwargs["meta"]["require_complete"] and not report["complete"]:
            # Keep ancestors of verified terminal leaves only, in original DFS order.
            kept = report["cleaned"]["nodes"]
            for n in reversed(kept):
                if n["id"] in terminal and n["parent"] is not None:
                    terminal.add(n["parent"])
            rows = [n for n in kept if n["id"] in terminal]
            report["filtered_steps"] = len(kept) - max(1, len(rows))
            report["kept_steps"] = max(0, len(rows) - 1)
            report["retained_leaves"] = report["terminal_leaves"]
            report["retained_routes"] = [
                r["id"] for r in doc.get("routes", []) if r["tip"] in terminal
            ]
            if rows:
                report["cleaned"]["nodes"] = rows
            else:
                report["cleaned"] = None
        if report["valid"] and kwargs["meta"]["level"] == "strict":
            if kwargs["meta"]["evidence"] == "actions":
                report["missing_evidence"] = {"field": "receipts_or_public_frames"}
            elif doc.get("format") == TREE:
                for node in doc["nodes"]:
                    missing = [key for key in _FRAME_FIELDS if key not in node["frame"]]
                    if missing:
                        report["missing_evidence"] = {"node": node["id"], "fields": missing}
                        break
                for route in doc["routes"]:
                    missing = [
                        key
                        for key in ("done", "outcome", "victory")
                        if key not in route["settings"]
                    ]
                    if missing:
                        report.setdefault(
                            "missing_evidence", {"route": route["id"], "fields": missing}
                        )
                        break
        return report
    except BadRecord as exc:
        return _report("unverifiable" if exc.unknown else "invalid", issues=[exc.issue])
    except (gzip.BadGzipFile, EOFError, zlib.error, UnicodeError, json.JSONDecodeError) as exc:
        return _report("invalid", issues=[{"code": "invalid_json", "message": str(exc)}])
    except RecursionError:
        return _report(
            "invalid", issues=[{"code": "too_deep", "message": "输入嵌套过深或包含循环引用"}]
        )
    except (SessionError, OSError, RuntimeError) as exc:
        return _report("unverifiable", issues=[{"code": "runtime_error", "message": str(exc)}])
    except (ValueError, TypeError, KeyError, IndexError, OverflowError, AttributeError) as exc:
        return _report("invalid", issues=[{"code": "invalid_record", "message": str(exc)}])


def _options(level, on_error, require_complete, rules):
    if level not in ("schema", "legal", "strict"):
        raise ValueError("level 需为 schema、legal 或 strict")
    if on_error not in ("reject", "keep_valid", "report"):
        raise ValueError("on_error 需为 reject、keep_valid 或 report")
    if type(require_complete) is not bool:
        raise ValueError("require_complete 需为布尔值")
    if require_complete and level == "schema":
        raise ValueError("只检查格式无法判断是否已结算，请使用 legal 或 strict")
    if not isinstance(rules, str) or not rules.strip() or not rules.isprintable():
        raise ValueError("rules 应为 auto、latest 或已安装的规则名称、摘要")


_ACTION_ERRORS = {
    "illegal_action",
    "after_terminal",
    "engine_rejected",
    "invalid_action",
    "extra_action",
}


def _apply_policy(report):
    """A completion filter must not turn a legal prefix into an illegal move."""
    report["action_legal"] = None
    if report["level"] != "schema" and report["valid"]:
        report["action_legal"] = True
        if missing := report.pop("missing_evidence", None):
            report.update(status="unverifiable", valid=False)
            report["issues"].append(
                dict(
                    code="missing_evidence",
                    message="动作可执行，但缺少严格核验所需的原始证据",
                    **missing,
                )
            )
        if report["require_complete"] and not report["complete"]:
            if report["valid"]:
                report.update(status="invalid", valid=False)
            report["issues"].append(
                {"code": "incomplete", "message": "存在未结算的路线，未满足整局要求"}
            )
    elif report["level"] != "schema" and any(x["code"] in _ACTION_ERRORS for x in report["issues"]):
        report["action_legal"] = False
    if (
        report["on_error"] == "report"
        or report["status"] == "unverifiable"
        or (
            not report["valid"]
            and (
                report["on_error"] == "reject"
                or (report["require_complete"] and not report.get("terminal_leaves"))
                or report["level"] == "strict"
            )
        )
    ):
        report["cleaned"] = None


def validate_record(
    source,
    *,
    mode=None,
    seed=None,
    band=None,
    players=None,
    team_share=None,
    executable=None,
    data_dir=None,
    rules="auto",
    versions_dir=None,
    level="legal",
    require_complete=False,
    on_error="keep_valid",
) -> dict:
    """Validate one recording without modifying its file or JSON-shaped source.

    auto resolves the recorded digest, otherwise the pinned recommended pack.
    schema runs without a simulator and never emits a cleaned recording. legal
    replays the actions and checks evidence present in the format. strict also
    requires per-step receipts or complete public frames. require_complete
    requires terminal outcomes on every original path. keep_valid cuts failed
    edges, reject suppresses partial records, report suppresses all copies.
    """
    return _validate_record(
        source,
        mode=mode,
        seed=seed,
        band=band,
        players=players,
        team_share=team_share,
        executable=executable,
        data_dir=data_dir,
        rules=rules,
        versions_dir=versions_dir,
        level=level,
        require_complete=require_complete,
        on_error=on_error,
    )
