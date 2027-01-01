"""Compare identical decisions in two verified environments. Never rewrite source evidence."""

from __future__ import annotations

from copy import deepcopy
from math import isfinite

from ._record_input import REPLAY, SESSION, BadRecord, simple_tree
from .rollout import replay_engine
from .session import EngineRejected, Session, SessionError

__all__ = ["check_compatibility"]


def _plan(doc):
    # Source validation has already materialised setup decisions, preferences and
    # the actual map seed. Do not pick a new map or re-run the source controller.
    if doc["format"] == SESSION:
        events = doc["events"]
        return events[0]["request"], (e["request"] for e in events[1:]), None
    if doc["format"] == REPLAY:
        return doc["start"], ({"action": row[2]} for row in doc["moves"]), None
    if "nodes" in doc:
        return doc, None, simple_tree(doc["nodes"])
    return doc, ({"action": a} for a in doc["actions"]), None


def _reset(sim, start):
    return sim.reset(
        start["mode"],
        start["seed"],
        seats=start.get("seats", 1),
        players=start.get("players"),
        team_share=start.get("teamShare"),
    )


def _changed(a, b):
    # Compare exposed states, not opaque engine handles or decision serial numbers.
    from .validation import _same

    for k in ("done", "round", "phase", "seat", "observation", "legal", "result"):
        x, y = a.get(k), b.get(k)
        if not _same(x, y):
            if isinstance(x, dict) and isinstance(y, dict):
                for name in sorted(x.keys() | y.keys()):
                    if name not in x or name not in y or not _same(x[name], y[name]):
                        return f"{k}.{name}"
            return k
    return None


def _score(view):
    result = view["result"]
    stats = (result.get("players") or [{}])[0].get("stats", {})
    return {
        "victory": result["victory"],
        "reason": result.get("reason"),
        "rounds_passed": result.get("roundsPassed"),
        "kills": stats.get("kills"),
        "leaks": stats.get("leaks"),
        "boss_damage": stats.get("bossDamage"),
        "activated_layers": stats.get("activatedLayers"),
    }


def _value(fn, before, action, after):
    if fn is None:
        from .gym_env import terminal_outcome

        return terminal_outcome(before, action, after)
    # Only an explicit local callback may supply a research objective.
    try:
        value = float(fn(deepcopy(dict(before)), deepcopy(action), deepcopy(dict(after))))
        if not isfinite(value):
            raise ValueError("nonfinite reward")
        return value
    except Exception as exc:
        raise BadRecord("reward_error", "自定义奖励未能返回有限数值", unknown=True) from exc


def _diff(report, a, b, where):
    if report["level"] == "legal" or report["first_state_difference"] is not None:
        return
    if field := _changed(a, b):
        report["first_state_difference"] = {**where, "field": field}


def _leaf(report, a, b, totals, where):
    report["compared_leaves"] += 1
    if not (a["done"] and b["done"]):
        report["incomplete_leaves"] += 1
        return
    if report["level"] != "reward":
        return
    delta = totals[1] - totals[0]
    if not all(map(isfinite, (*totals, delta))):
        raise BadRecord("reward_error", "奖励累计超出可表示范围", unknown=True)
    report["outcomes"].append(
        dict(
            **where,
            source=_score(a),
            target=_score(b),
            source_return=totals[0],
            target_return=totals[1],
            delta=delta,
        )
    )


def _step(report, left, right, a, b, action, totals, where, fn):
    from .validation import _act

    try:
        x = _act(left, a, action)
    except BadRecord as exc:
        raise BadRecord(
            "source_replay_error", "原局动作无法在比较过程中重建", unknown=True, **where
        ) from exc
    try:
        y = _act(right, b, action)
    except BadRecord as exc:
        report["issues"].append(dict(exc.issue, **where, action=action))
        return x, None, totals
    if (
        report["level"] != "legal"
        and report["first_purchase_difference"] is None
        and action[0] in ("buy", "pickReward")
        and len(action) > 1
        and type(action[1]) is int
    ):

        def item(view):
            shop = view["observation"]["self"].get("shop") or {}
            slots = ((shop.get("offer") or {}) if action[0] == "pickReward" else shop).get(
                "slots"
            ) or []
            index = action[1]
            return (slots[index] or {}).get("id") if 0 <= index < len(slots) else None

        original, target = item(a), item(b)
        if original != target:
            report["first_purchase_difference"] = {
                **where,
                "action": action,
                "source": original,
                "target": target,
            }
    report["compared_steps"] += 1
    _diff(report, x, y, where)
    if report["level"] == "reward" and (fn is not None or x["done"] or y["done"]):
        r1, r2 = _value(fn, a, action, x), _value(fn, b, action, y)
        if r1 != r2 and report["first_reward_difference"] is None:
            report["first_reward_difference"] = dict(**where, source=r1, target=r2)
        totals = (totals[0] + r1, totals[1] + r2)
    return x, y, totals


def _compare(doc, left, right, report, fn):
    start, events, shape = _plan(doc)
    a = _reset(left, start)
    try:
        b = _reset(right, start)
    except EngineRejected:
        report["issues"].append(
            {"code": "target_reset", "step": 0, "message": "目标规则拒绝原始开局"}
        )
        return
    _diff(report, a, b, {"step": 0})
    totals = (0.0, 0.0)
    if shape is None:
        step = 0
        for i, event in enumerate(events, 1):
            if event.get("op") == "clone":
                previous = a, b
                a, b = left.clone(a, event.get("seed")), right.clone(b, event.get("seed"))
                if previous[0]["session"]:
                    left.drop(previous[0])
                    right.drop(previous[1])
                _diff(report, a, b, {"step": step, "event": i})
                continue
            step += 1
            action = event["action"] if "action" in event else ["layout", event["layout"]]
            a, b, totals = _step(report, left, right, a, b, action, totals, {"step": step}, fn)
            if b is None:
                return
        _leaf(report, a, b, totals, {"step": step})
        return

    # Retain a cursor only at forks with unvisited children. An incompatible
    # edge is local to its subtree. Return totals are immutable at sibling forks.
    root, nodes = shape
    stack = [(root, a, b, totals, 0, 0)]
    while stack:
        uid, a, b, totals, depth, index = stack.pop()
        children = nodes[uid]["children"]
        if not children:
            _leaf(report, a, b, totals, {"node": uid, "step": depth})
        else:
            if index + 1 < len(children):
                stack.append((uid, a, b, totals, depth, index + 1))
                a, b = left.clone(a), right.clone(b)
            child = children[index]
            where = {"node": child, "parent": uid, "step": depth + 1}
            x, y, returns = _step(
                report, left, right, a, b, nodes[child]["action"], totals, where, fn
            )
            if y is not None:
                stack.append((child, x, y, returns, depth + 1, 0))
                continue
            a = x
        if a["session"]:
            left.drop(a)
            right.drop(b)


def check_compatibility(
    source,
    *,
    target=None,
    level="state",
    rules="auto",
    data_dir=None,
    target_data_dir=None,
    executable=None,
    target_executable=None,
    versions_dir=None,
    mode=None,
    seed=None,
    band=None,
    players=None,
    team_share=None,
    reward_fn=None,
) -> dict:
    """Re-evaluate one verified source in a second local environment.

    level is legal (actions), state (also compare public states and menus), or
    reward (also compare returns for every original terminal leaf). A reward_fn
    must be a deterministic callable (before, action, after) -> finite number.
    No automated decision or external training label is inferred from the file.
    """
    from .validation import validate_record

    if level not in ("legal", "state", "reward"):
        raise ValueError("level 需为 legal、state 或 reward")
    if reward_fn is not None and (level != "reward" or not callable(reward_fn)):
        raise ValueError("请在 reward 级别传入可调用的 reward_fn")
    if target is None:
        target = "auto" if target_data_dir is not None else "latest"
    if not isinstance(target, str) or not target.strip():
        raise ValueError("请指定目标规则")
    original = validate_record(
        source,
        rules=rules,
        data_dir=data_dir,
        executable=executable,
        versions_dir=versions_dir,
        mode=mode,
        seed=seed,
        band=band,
        players=players,
        team_share=team_share,
        on_error="reject",
    )
    cleaned = original.pop("cleaned")
    report = {
        "status": "unverifiable",
        "level": level,
        "source": original,
        "target": {"rules_requested": target, "rules_version": None, "engine_sha256": None},
        "actions_compatible": None,
        "state_compatible": None,
        "reward_compatible": None,
        "compared_steps": 0,
        "compared_leaves": 0,
        "incomplete_leaves": 0,
        "issues": [],
        "first_state_difference": None,
        "first_purchase_difference": None,
        "first_reward_difference": None,
        "outcomes": [],
        "reward": ("custom" if reward_fn is not None else "terminal_outcome")
        if level == "reward"
        else None,
        "external_labels_verified": False,
    }
    if not original["valid"]:
        report["issues"].append(
            {"code": "source_" + original["status"], "message": "原记录未通过复验，未尝试迁移"}
        )
        return report
    try:
        engine = replay_engine(original["engine_sha256"], executable)
        with (
            Session(
                engine, data_dir, rules_version=original["rules_version"], versions_dir=versions_dir
            ) as left,
            Session(
                target_executable, target_data_dir, rules=target, versions_dir=versions_dir
            ) as right,
        ):
            if left.engine_sha256 != original["engine_sha256"]:
                raise BadRecord("engine_mismatch", "比较时原内核发生变化", unknown=True)
            report["target"].update(
                rules_version=right.rules_version, engine_sha256=right.engine_sha256
            )
            _compare(cleaned, left, right, report, reward_fn)
    except BadRecord as exc:
        report["issues"].append(exc.issue)
        return report
    except (OSError, ValueError, SessionError, RuntimeError) as exc:
        report["issues"].append(
            {"code": getattr(exc, "code", "runtime_error"), "message": str(exc)}
        )
        return report
    report["actions_compatible"] = not report["issues"]
    if report["first_state_difference"] is not None:
        report["state_compatible"] = False
    if report["issues"]:
        report["status"] = "incompatible"
        return report
    if level != "legal":
        report["state_compatible"] = report["first_state_difference"] is None
    if level == "reward" and not report["incomplete_leaves"]:
        report["reward_compatible"] = report["first_reward_difference"] is None
    report["status"] = "compatible"
    if False in (report["state_compatible"], report["reward_compatible"]):
        report["status"] = "incompatible"
    elif level == "reward" and report["incomplete_leaves"]:
        report["status"] = "unverifiable"
        report["issues"].append({"code": "incomplete", "message": "未结算的路线没有完整收益"})
    return report
