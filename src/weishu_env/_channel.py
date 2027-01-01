"""One synchronous JSON-lines stream. The session serializes all requests."""

from __future__ import annotations

import json
import subprocess
from collections import deque
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures import TimeoutError as FutureTimeout
from subprocess import PIPE, Popen, TimeoutExpired
from threading import Thread
from typing import BinaryIO

_MAX_REPLY = 64 * 1024 * 1024


class SessionError(RuntimeError):
    """No usable reply. The uncertain action must not be retried blindly."""


class SessionTimeout(SessionError, TimeoutError):
    """The timeout covers both writing the request and waiting for the reply."""


class EngineRejected(SessionError):
    """Explicit rejection by simcore. The previously confirmed view is valid."""


def _drain(stream: BinaryIO, tail: deque[bytes]) -> None:
    while block := stream.read1(2048):
        tail.append(block)


class Channel:
    """A process dedicated to one command family (match or live)."""

    def __init__(self, command: list[str]) -> None:
        self._tail: deque[bytes] = deque(maxlen=3)
        try:
            self.process = Popen(
                command,
                stdin=PIPE,
                stdout=PIPE,
                stderr=PIPE,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except OSError as exc:
            raise SessionError(f"Cannot start simcore: {exc}") from exc
        self._errors = Thread(
            target=_drain,
            args=(self.process.stderr, self._tail),
            name="simcore-stderr",
            daemon=True,
        )
        self._errors.start()
        self._io = ThreadPoolExecutor(1, thread_name_prefix="simcore-io")
        self._closed = False

    def _exchange(self, payload: bytes) -> bytes:
        self.process.stdin.write(payload)
        self.process.stdin.flush()
        line = self.process.stdout.readline(_MAX_REPLY + 1)
        if not line.endswith(b"\n") or len(line) > _MAX_REPLY:
            raise OSError("EOF or invalid simcore response length")
        return line.rstrip(b"\r\n")

    def request(self, payload: bytes, timeout: float) -> tuple[dict, bytes]:
        if self._closed:
            raise SessionError("simcore channel is closed")
        # Keep the timeout effective even for a full stdin pipe on Windows.
        future = self._io.submit(self._exchange, payload + b"\n")
        try:
            line = future.result(timeout)
            reply = json.loads(line)
            if not isinstance(reply, dict):
                raise TypeError("expected JSON object")
        except FutureTimeout as exc:
            self.close(abort=True)
            raise SessionTimeout(f"simcore did not respond in {timeout:g}s") from exc
        except (OSError, ValueError, TypeError, RecursionError) as exc:
            self.close(abort=True)
            tail = b"".join(self._tail).decode("utf-8", errors="replace").strip()
            raise SessionError(f"simcore communication failed: {exc}. {tail}") from exc
        except BaseException:
            self.close(abort=True)
            raise
        if "error" in reply:
            raise EngineRejected(str(reply["error"]))
        return reply, line

    def close(self, *, abort: bool = False) -> None:
        if self._closed:
            return
        self._closed = True
        proc = self.process
        if abort and proc.poll() is None:
            proc.kill()
        self._io.shutdown(wait=True)
        try:
            proc.stdin.close()
        except OSError:
            pass
        try:
            proc.wait(timeout=1)
        except TimeoutExpired:
            proc.kill()
            proc.wait()
        self._errors.join()
        proc.stderr.close()
        proc.stdout.close()

    def __del__(self) -> None:
        if not getattr(self, "_closed", True):
            self.close(abort=True)
