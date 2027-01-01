"""Caller-supplied policies for batch collection, without dynamic imports or script paths.

See examples/collect_agent.py. A batch is started by trusted Python code, never by
executing a name, path or object supplied in a recording or through a web request.
"""

from __future__ import annotations

import hashlib
import re
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol

from .actions import Action

# Historical recording identifier for read-only progress and replay compatibility.
EXPLORATION = "explore-v1"
_CUSTOM = re.compile(r"custom-[A-Za-z0-9][A-Za-z0-9_-]{0,47}")


def is_custom_policy(value: object) -> bool:
    return isinstance(value, str) and _CUSTOM.fullmatch(value) is not None


class BatchAgent(Protocol):
    def choose(self, observation: dict, phase: str, actions: list[Action]) -> Action:
        """Return one complete action from this decision's public menu."""
        ...


@dataclass(frozen=True)
class PolicyFactory:
    """Create a fresh agent for each episode.

    build(opening, job_index, preferences) must return an object with choose().
    The index is stable across worker counts. With multiple workers use a module-level
    factory. Declare the source files, weights and configuration that identify your
    policy in a stable order. Only a combined digest goes into the recording.
    """

    name: str
    build: Callable[[str, int, dict | None], BatchAgent]
    files: tuple[Path, ...]

    def __post_init__(self):
        if not isinstance(self.name, str) or not is_custom_policy("custom-" + self.name):
            raise ValueError("策略名用 1 至 48 个字母、数字、下划线或短横线，以字母或数字开头")
        if not callable(self.build):
            raise TypeError("请提供每局创建策略的工厂函数")
        if not isinstance(self.files, tuple) or not self.files:
            raise ValueError("请按固定顺序提供策略代码、配置或权重文件")
        object.__setattr__(self, "files", tuple(Path(p).resolve() for p in self.files))

    @property
    def policy_id(self) -> str:
        return "custom-" + self.name

    def fingerprint(self) -> str:
        """Bind the declared inputs. A digest cannot attest to undeclared dependencies."""
        h = hashlib.sha256(self.policy_id.encode("ascii") + b"\0")
        for path in self.files:
            if not path.is_file():
                raise ValueError("策略来源文件不存在或不是普通文件")
            with path.open("rb") as f:
                h.update(hashlib.file_digest(f, "sha256").digest())
        return h.hexdigest()

    def annotations(self, agent: BatchAgent, *, final: bool) -> dict:
        """Optional extra JSON fields for a recorded decision or an episode summary."""
        return {}
