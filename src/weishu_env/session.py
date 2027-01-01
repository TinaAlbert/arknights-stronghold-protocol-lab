"""Pinned simcore session, isolated decision views and confirmed action histories."""

from __future__ import annotations

import hashlib
import json
import math
import os
from dataclasses import dataclass, field
from pathlib import Path
from threading import RLock
from typing import Self

from ._channel import Channel, EngineRejected, SessionError, SessionTimeout
from .rule_selector import (
    DEFAULT_DATA_DIR,
    RuleSelectionError,
    _select_rules,
    required_extensions,
)
from .rules import verify_rules

__all__ = [
    "DEFAULT_DATA_DIR",
    "DEFAULT_EXECUTABLE",
    "EXTENDED_EXECUTABLE",
    "EngineRejected",
    "ReplayError",
    "Session",
    "SessionError",
    "SessionTimeout",
    "StaleDecision",
    "View",
]

_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_EXECUTABLE = _ROOT / "build" / "runtime" / ("simcore.exe" if os.name == "nt" else "simcore")
EXTENDED_EXECUTABLE = _ROOT / "build/research/runtime" / DEFAULT_EXECUTABLE.name
_FORMAT = "weishu-session/1"


class StaleDecision(SessionError):
    """The view belongs to another process, reset, branch, or decision."""


class ReplayError(SessionError):
    """The checkpoint could not be validated against this engine and rule set."""


class View(dict):
    """Original simcore keys. The local capability is never sent as an observation."""

    __slots__ = ("_token",)


@dataclass(slots=True, frozen=True)
class _Cursor:
    # A fork references its immutable prefix. No repeated copying of observations.
    previous: _Cursor | None
    request: bytes
    receipt: str
    decision: int | None
    token: object = field(default_factory=object, repr=False)


def _wire(value: object, *, sort_keys: bool = False) -> bytes:
    return json.dumps(
        value, allow_nan=False, ensure_ascii=False, separators=(",", ":"), sort_keys=sort_keys
    ).encode("utf-8")


def _receipt(raw: bytes, view: dict) -> str:
    # v0.3.3 appends session last. A restored fork can have a different handle.
    suffix = b',"session":' + str(view["session"]).encode() + b"}"
    if raw.endswith(suffix):
        return hashlib.sha256(memoryview(raw)[: -len(suffix)]).hexdigest()
    body = _wire({k: v for k, v in view.items() if k != "session"})
    return hashlib.sha256(body[:-1]).hexdigest()


def _valid_view(reply: dict) -> bool:
    if (
        type(reply.get("session")) is not int
        or reply["session"] < 0
        or type(reply.get("round")) is not int
        or not isinstance(reply.get("phase"), str)
    ):
        return False
    if reply.get("done") is True:
        return reply["phase"] == "result" and isinstance(reply.get("result"), dict)
    return (
        reply.get("done") is False
        and type(reply.get("id")) is int
        and type(reply.get("seat")) is int
        and isinstance(reply.get("legal"), list)
        and isinstance(reply.get("observation"), dict)
    )


class Session:
    """One resident simcore match per instance. Use as a context manager.

    Keep the latest returned View per branch and pass it back to step/clone/drop.
    Calls on one instance are serialized. Use separate instances for independent matches.
    """

    def __init__(
        self,
        executable: str | Path | None = None,
        data_dir: str | Path | None = None,
        timeout: float = 30.0,
        rules_version: str | None = None,
        *,
        rules: str = "auto",
        versions_dir: str | Path | None = None,
    ):
        if type(timeout) not in (float, int) or not math.isfinite(timeout) or timeout <= 0:
            raise ValueError("timeout must be positive and finite")
        self.timeout = timeout
        self.executable = Path(executable or DEFAULT_EXECUTABLE).resolve()
        try:
            self.data_dir, self.rules_version = _select_rules(
                rules, data_dir=data_dir, recorded=rules_version, versions_dir=versions_dir
            )
        except RuleSelectionError as exc:
            if rules_version is not None:
                raise ReplayError(str(exc)) from exc
            raise
        required = required_extensions(self.data_dir)
        if required and self.executable == DEFAULT_EXECUTABLE.resolve():
            self.executable = EXTENDED_EXECUTABLE.resolve()
            if not self.executable.is_file():
                raise SessionError("该自定义规则需要扩展引擎，请先运行 .\\prepare.ps1 -Research")
        with self.executable.open("rb") as binary:
            self.engine_sha256 = hashlib.file_digest(binary, "sha256").hexdigest()
        self._lock = RLock()
        self._branches: dict[int, _Cursor] = {}
        self._main = 0
        self._channel: Channel | None = Channel(
            [str(self.executable), "match", "--data", str(self.data_dir)]
        )
        self._tables: Channel | None = None
        self._closed = False
        if required:
            try:
                support, _ = self._call(_wire({"op": "weishusupports"}))
                if any(support.get(k) != 1 for k in required):
                    raise SessionError("当前引擎未实现需要的扩展")
            except SessionError as exc:
                self.close()
                raise SessionError("自定义规则与引擎不兼容，请核对版本并构建扩展引擎") from exc

    def __enter__(self) -> Self:
        self._ensure_open()
        return self

    def __exit__(self, *args) -> None:
        self.close()

    def close(self) -> None:
        with self._lock:
            self._closed = True
            self._branches.clear()
            if self._channel is not None:
                self._channel.close()
                self._channel = None
            if self._tables is not None:
                self._tables.close()
                self._tables = None

    def _ensure_open(self) -> None:
        if self._closed:
            raise SessionError("session has been closed")

    def _cursor(self, view: View) -> _Cursor:
        self._ensure_open()
        if isinstance(view, View) and type(view.get("session")) is int:
            cursor = self._branches.get(view["session"])
            if (
                cursor is not None
                and getattr(view, "_token", None) is cursor.token
                and type(view.get("id")) is type(cursor.decision)
                and view.get("id") == cursor.decision
                and view.get("done") is (cursor.decision is None)
            ):
                return cursor
        raise StaleDecision("pass the current View for this session and branch")

    def _invalidate(self, detail: str) -> None:
        if self._channel is not None:
            self._channel.close(abort=True)
            self._channel = None
        raise SessionError(detail)

    def _call(self, payload: bytes) -> tuple[dict, bytes]:
        self._ensure_open()
        if self._channel is None:
            raise SessionError(
                "simcore unavailable: use restore(checkpoint) or start a new Session"
            )
        try:
            return self._channel.request(payload, self.timeout)
        except EngineRejected:
            raise
        except BaseException:
            self._channel.close(abort=True)
            self._channel = None
            raise

    def _advance(self, request: dict, parent: _Cursor | None = None) -> View:
        op = request["op"]
        payload = _wire(request)
        reply, raw = self._call(payload)
        if not _valid_view(reply):
            self._invalidate(f"invalid view after {op}")
        handle = reply["session"]
        if op == "reset":
            if handle != 0:
                self._invalidate("reset did not return the main session")
            self._branches.clear()
            self._main = 0
        elif op == "clone":
            if handle == 0 or handle in self._branches:
                self._invalidate("simcore reused an active branch")
        elif request["session"] != handle:
            self._invalidate("reply for a different branch")
        receipt = _receipt(raw, reply)
        if op == "observe":
            if parent is None or receipt != parent.receipt:
                self._invalidate("unexpected state change on observation")
            cursor = parent
        else:
            cursor = _Cursor(parent, payload, receipt, reply.get("id"))
            self._branches[handle] = cursor
        view = View(reply)
        view._token = cursor.token
        return view

    def reset(
        self,
        mode: str = "mode_single_20",
        seed: int = 1,
        seats: int = 1,
        players: list | None = None,
        team_share: float | None = None,
    ) -> View:
        """A successful reset invalidates all previous views, including forks."""
        with self._lock:
            request = {"op": "reset", "mode": mode, "seed": seed, "seats": seats}
            if players is not None:
                request["players"] = players
            if team_share is not None:
                request["teamShare"] = team_share
            return self._advance(request)

    def observe(self, view: View | None = None) -> View:
        """Observe the main match, or a named branch without advancing it."""
        with self._lock:
            self._ensure_open()
            if view is None:
                handle = self._main
                if handle not in self._branches:
                    raise StaleDecision("call reset first")
                cursor = self._branches[handle]
            else:
                cursor = self._cursor(view)
                handle = view["session"]
            return self._advance({"op": "observe", "session": handle}, cursor)

    def step(self, view: View, action: list | None = None, *, layout: dict | None = None) -> View:
        """Submit one menu/movement action or a complete target layout."""
        with self._lock:
            cursor = self._cursor(view)
            if cursor.decision is None:
                raise StaleDecision("match has ended")
            if (layout is None) == (action is None):
                raise ValueError("pass exactly one action or layout")
            request = {"op": "step", "session": view["session"], "id": cursor.decision}
            if action is not None:
                request["action"] = action
            else:
                request["layout"] = layout
            return self._advance(request, cursor)

    def clone(self, view: View, seed: int | None = None) -> View:
        """Clone all state. Optional reseeding applies to future draws only."""
        with self._lock:
            cursor = self._cursor(view)
            request = {"op": "clone", "session": view["session"]}
            if seed is not None:
                request["seed"] = seed
            return self._advance(request, cursor)

    def drop(self, view: View) -> None:
        with self._lock:
            self._cursor(view)
            handle = view["session"]
            if handle in (0, self._main):
                raise ValueError("cannot drop the main match")
            reply, _ = self._call(_wire({"op": "drop", "session": handle}))
            if reply != {"dropped": handle}:
                self._invalidate("wrong drop acknowledgement")
            del self._branches[handle]

    def battle(self, spec: dict) -> dict:
        """Standalone battle. Does not advance any decision or produce a checkpoint event."""
        with self._lock:
            return self._call(_wire({"op": "battle", "spec": spec}))[0]

    def table(self, name: str, mode: str = "mode_single_20") -> dict:
        """Get public mode metadata from the isolated, lazy simcore live table interface."""
        if name not in {"enemy_traits", "wave_sites"}:
            raise ValueError("expected enemy_traits or wave_sites")
        with self._lock:
            self._ensure_open()
            if self._tables is None:
                if verify_rules(self.data_dir) != self.rules_version:
                    raise ReplayError("data changed since this match was opened")
                channel = Channel([str(self.executable), "live"])
                try:
                    channel.request(
                        _wire({"op": "open", "directory": str(self.data_dir), "clock": "device"}),
                        self.timeout,
                    )
                except BaseException:
                    channel.close(abort=True)
                    raise
                self._tables = channel
            response, _ = self._tables.request(_wire({"op": name, "mode": mode}), self.timeout)
            if response.get("ok") is not True or not isinstance(response.get("data"), dict):
                raise SessionError("invalid simcore table response")
            return response["data"]

    def receipt(self, view: View) -> str:
        """Return the current branch receipt without copying its full action history."""
        with self._lock:
            self._ensure_open()
            return self._cursor(view).receipt

    def checkpoint(self, view: View | None = None) -> dict:
        """Export only confirmed commands for one lineage, even after an I/O failure."""
        with self._lock:
            self._ensure_open()
            cursor = self._cursor(view) if view is not None else self._branches.get(self._main)
            if cursor is None:
                raise StaleDecision("no confirmed reset")
            events = []
            while cursor is not None:
                request = json.loads(cursor.request)
                request.pop("session", None)
                events.append({"request": request, "receipt": cursor.receipt})
                cursor = cursor.previous
            events.reverse()
            record = {
                "format": _FORMAT,
                "engine_sha256": self.engine_sha256,
                "rules_version": self.rules_version,
                "events": events,
            }
            record["digest"] = hashlib.sha256(_wire(record, sort_keys=True)).hexdigest()
            return record

    def _validate(self, checkpoint: dict) -> list[dict]:
        try:
            record = json.loads(_wire(checkpoint))
        except (ValueError, TypeError, RecursionError) as exc:
            raise ReplayError("not a JSON checkpoint") from exc
        if not isinstance(record, dict) or record.get("format") != _FORMAT:
            raise ReplayError("invalid checkpoint format")
        if record.get("rules_version") != self.rules_version:
            raise ReplayError("checkpoint uses different rules")
        if record.get("engine_sha256") != self.engine_sha256:
            raise ReplayError("checkpoint uses a different engine")
        if record.pop("digest", None) != hashlib.sha256(_wire(record, sort_keys=True)).hexdigest():
            raise ReplayError("checkpoint contents changed")
        events = record.get("events")
        if not isinstance(events, list) or not events:
            raise ReplayError("empty checkpoint")
        for index, event in enumerate(events):
            if not isinstance(event, dict) or not isinstance(event.get("receipt"), str):
                raise ReplayError(f"invalid checkpoint record {index}")
            request = event.get("request")
            allowed = ("reset",) if index == 0 else ("clone", "step")
            if (
                not isinstance(request, dict)
                or request.get("op") not in allowed
                or "session" in request
            ):
                raise ReplayError(f"invalid checkpoint operation {index}")
        return events

    def _replay(self, events: list[dict]) -> View:
        view = None
        for index, event in enumerate(events):
            previous = view
            cursor = None
            request = event["request"].copy()
            if previous is not None:
                request["session"] = previous["session"]
                cursor = self._cursor(previous)
            try:
                view = self._advance(request, cursor)
            except EngineRejected as exc:
                raise ReplayError(f"command rejected at event {index}: {exc}") from exc
            if self._cursor(view).receipt != event["receipt"]:
                raise ReplayError(f"view mismatch at event {index}")
            if request["op"] == "clone" and previous["session"] != 0:
                self.drop(previous)
        return view

    def restore(self, checkpoint: dict) -> View:
        """Rebuild in a clean process and swap only after every view matches.

        The selected lineage becomes the logical main match. Old views are stale.
        A request with an unknown outcome never enters the confirmed prefix.
        """
        with self._lock:
            self._ensure_open()
            events = self._validate(checkpoint)
            with Session(self.executable, self.data_dir, self.timeout, self.rules_version) as trial:
                if trial.engine_sha256 != self.engine_sha256:
                    raise ReplayError("engine changed since this match was opened")
                view = trial._replay(events)
                self._main = view["session"]
                self._branches = {self._main: trial._cursor(view)}
                self._channel, trial._channel = trial._channel, self._channel
            return view
