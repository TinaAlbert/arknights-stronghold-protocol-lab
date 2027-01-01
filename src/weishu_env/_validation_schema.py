"""Inert format checks. No lookup or loading of engines, policies or rule bundles."""

from __future__ import annotations

import gzip

from ._record_input import REPLAY, SEQUENCE, SESSION, TRACE, TREE, BadRecord
from .rules._bundle import fingerprint, is_digest


def _require(ok, message, **where):
    if not ok:
        raise BadRecord("invalid_schema", message, **where)


def _action(row, **where):
    _require(
        isinstance(row, list) and row and isinstance(row[0], str) and row[0].strip(),
        "需要以非空动词开头的动作数组",
        **where,
    )
    if row[0] == "layout":
        _require(len(row) == 2 and isinstance(row[1], dict), "布阵需要一个对象", **where)


def _uint(seed):
    return type(seed) is int and 0 <= seed < 2**32


def _checkpoint(doc):
    _require(
        doc.keys() == {"format", "events", "engine_sha256", "rules_version", "digest"},
        "检查点字段不符",
    )
    if fingerprint({k: v for k, v in doc.items() if k != "digest"}) != doc["digest"]:
        raise BadRecord("digest_mismatch", "检查点摘要不符")
    events = doc["events"]
    _require(isinstance(events, list) and events, "缺少重置事件")
    steps = 0
    for i, e in enumerate(events):
        _require(
            isinstance(e, dict)
            and e.keys() == {"receipt", "request"}
            and is_digest(e["receipt"])
            and isinstance(e["request"], dict),
            "事件请求或回执缺失",
            event=i,
        )
        r = e["request"]
        op = r.get("op")
        if not i:
            _require(
                op == "reset"
                and r.keys() <= {"op", "mode", "seed", "seats", "players", "teamShare"}
                and isinstance(r.get("mode"), str)
                and r["mode"]
                and _uint(r.get("seed"))
                and type(r.get("seats")) is int
                and r["seats"] > 0
                and (
                    "players" not in r
                    or (
                        isinstance(r["players"], list)
                        and all(isinstance(x, dict) for x in r["players"])
                    )
                )
                and ("teamShare" not in r or type(r["teamShare"]) in (float, int)),
                "检查点起点不符",
                event=0,
            )
        elif op == "clone":
            _require(
                r.keys() <= {"op", "seed"} and ("seed" not in r or _uint(r["seed"])),
                "克隆参数不符",
                event=i,
            )
        else:
            _require(
                op == "step"
                and type(r.get("id")) is int
                and r.keys() in ({"op", "id", "action"}, {"op", "id", "layout"}),
                "操作事件不符",
                event=i,
            )
            _action(r["action"] if "action" in r else ["layout", r["layout"]], event=i)
            steps += 1
    return steps


def _episode(folder, steps):
    from ._batch_record import _file, _read_row
    from ._record_input import load_record

    _file(folder / "checkpoint.json")
    for path in (
        folder.parent / "manifest.json",
        folder.parent / "report.json",
        folder / "summary.json",
    ):
        _require(isinstance(load_record(_file(path)), dict), "批次材料应为对象")
    with gzip.open(_file(folder / "events.jsonl.gz"), "rb") as stream:
        for i in range(steps):
            row = _read_row(stream, i)
            _require(
                row.get("type") == "decision"
                and type(row.get("step")) is int
                and row["step"] == i
                and isinstance(row.get("observation"), dict)
                and isinstance(row.get("menu"), list)
                and type(row.get("action_index")) is int
                and type(row.get("reward")) in (int, float),
                "决策事件字段不符",
                step=i + 1,
            )
            _action(row.get("action"), step=i + 1)
        end = _read_row(stream, steps)
        _require(
            not stream.read(1)
            and end.get("type") in ("terminal", "truncated")
            and isinstance(end.get("result" if end["type"] == "terminal" else "observation"), dict),
            "事件结束记录不符",
        )


def _replay(doc):
    from ._replay_record import _START, InvalidReplay, _check_document

    try:
        _check_document(doc, None)
    except InvalidReplay as exc:
        raise BadRecord(exc.code, str(exc)) from exc
    start = doc["start"]
    _require(
        isinstance(start, dict)
        and start.keys() == _START
        and all(isinstance(start[k], str) and start[k] for k in ("map", "mode", "band"))
        and all(_uint(start[k]) for k in ("seed", "requestedSeed"))
        and all(
            isinstance(start[k], list) and all(isinstance(v, str) for v in start[k])
            for k in ("bands", "maps")
        )
        and start["band"] in start["bands"]
        and (start["drawSeed"] is None if len(start["bands"]) == 1 else _uint(start["drawSeed"]))
        and all(is_digest(x) for x in doc["receipts"])
        and isinstance(doc["result"], dict),
        "原局起点、回执或结算字段不符",
    )
    for step, row in enumerate(doc["moves"], 1):
        _require(
            isinstance(row, list)
            and len(row) == 3
            and isinstance(row[0], str)
            and type(row[1]) is int,
            "原局动作格式不符",
            step=step,
        )
        _action(row[2], step=step)
    return len(doc["moves"])


def check_schema(doc, folder):
    fmt = doc.get("format", TRACE)
    if fmt == SESSION:
        steps = _checkpoint(doc)
        if folder is not None:
            _episode(folder, steps)
        return steps
    if fmt == REPLAY:
        return _replay(doc)
    if fmt == TREE or "nodes" in doc:
        for n in doc["nodes"]:
            if n["parent"] is not None:
                _action(n["action"], node=n["id"])
        return len(doc["nodes"]) - 1
    actions = doc.get("actions")
    _require(isinstance(actions, list), "需要 actions 数组")
    if fmt == SEQUENCE:
        from .viewer_trial import _check_action, valid_name

        _require(
            doc.keys() <= {"format", "kind", "name", "control", "actions"}
            and valid_name(doc.get("name"))
            and doc.get("control", "play") in ("play", "all")
            and 1 <= len(actions) <= 1024,
            "静态操作序列字段不符",
        )
        for i, row in enumerate(actions, 1):
            _require(_check_action(row), "静态操作参数不符", step=i)
    else:
        for i, row in enumerate(actions, 1):
            _action(row, step=i)
    return len(actions)
