"""Select verified, locally installed simcore rules without following paths from a recording."""

from __future__ import annotations

import os
import re
from pathlib import Path

from .rules import RuleError, verify_rules
from .rules._bundle import MANIFEST, SEASON, is_digest, read_json

_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_DATA_DIR = _ROOT / "data/base"
_LOCK = _ROOT / "config/engine.lock.json"
_OFFLINE_VERSIONS = DEFAULT_DATA_DIR.parent / "versions"
_VERSIONS = DEFAULT_DATA_DIR.parent / "viewer-versions"


class RuleSelectionError(RuleError):
    """An invalid request, unavailable package or conflict with recorded evidence."""

    def __init__(self, code: str, message: str):
        self.code = code
        super().__init__(message)


def required_extensions(data_dir: Path) -> frozenset[str]:
    """Never let a formula silently disappear when a custom pack meets an older engine."""
    if data_dir == DEFAULT_DATA_DIR.resolve():
        # verify_rules already requires the exact pinned base digest for this directory.
        return frozenset()
    tables = data_dir / "season"
    required = set()
    for table, feature in (("bands", "openings"), ("bonds", "members"), ("chess", "members")):
        raw = (tables / (table + ".json")).read_bytes()
        if b'"weishuCustom"' in raw:
            required.add(feature)
    return frozenset(required)


def _pin() -> tuple[str, str]:
    try:
        lock = read_json(_LOCK)
        digest, name = lock.get("rules_sha256"), lock.get("pack")
        if (
            lock.get("season") != SEASON
            or not is_digest(digest)
            or not isinstance(name, str)
            or not name
        ):
            raise RuleError("标准包的赛季、版本名或摘要无效")
        return digest, name
    except RuleError as exc:
        raise RuleSelectionError("invalid_bundle", "无法核对标准规则锁文件") from exc


def _local(path: Path) -> Path:
    """A discovered package and its library must both stay at their designated locations."""
    path = Path(os.path.abspath(path))
    if path.is_symlink() or path.is_junction() or path.resolve() != path:
        raise RuleSelectionError("invalid_bundle", "规则目录存在重定向，已停止加载")
    return path


def _libraries(versions_dir):
    libraries = (
        (("versions", Path(versions_dir)),)
        if versions_dir is not None
        else (("offline", _OFFLINE_VERSIONS), ("viewer", _VERSIONS))
    )
    for source, directory in libraries:
        root = _local(directory)
        if root.exists() and not root.is_dir():
            raise RuleSelectionError("invalid_bundle", "指定的版本库不是目录")
        yield source, root


def _checked(path: Path, expected: str | None = None) -> tuple[Path, str]:
    path = _local(path)
    if not path.is_dir():
        raise RuleSelectionError("rules_unavailable", f"未安装所需的规则包 {expected or path.name}")
    try:
        digest = verify_rules(path)
    except RuleError as exc:
        raise RuleSelectionError("invalid_bundle", f"规则包 {path.name} 校验失败，{exc}") from exc
    if expected is not None and digest != expected:
        raise RuleSelectionError(
            "version_mismatch", f"规则摘要不符，需要 {expected}，实际为 {digest}"
        )
    return path, digest


def _valid_name(value: object) -> bool:
    return (
        isinstance(value, str)
        and value.isprintable()
        and bool(value.strip())
        and value not in (".", "..")
        and not any(c in value for c in ("/", "\\", ":"))
    )


def _name(path: Path) -> str | None:
    manifest = path / MANIFEST
    if manifest.is_symlink() or not manifest.is_file():
        return None
    patch = read_json(manifest).get("patch")
    name = patch.get("name") if isinstance(patch, dict) else None
    return name if _valid_name(name) else None


def _candidates(versions_dir, *, prefix="", name=None):
    """Ignore unrelated staging directories and damaged builds. Never trust a manifest alone."""
    for source, root in _libraries(versions_dir):
        if not root.exists():
            continue
        for path in sorted(root.iterdir()):
            if not is_digest(path.name) or not path.name.startswith(prefix):
                continue
            try:
                path = _local(path)
                if name is not None and _name(path) != name:
                    continue
                path, digest = _checked(path, path.name)
            except RuleError:
                continue
            yield source, path, digest


def list_rule_versions(*, versions_dir: str | Path | None = None) -> list[dict]:
    """Return verified packages with stable selectors and no local paths."""
    pinned, pack = _pin()
    versions = {}

    def add(source, path, digest):
        standard = source == "base"
        versions[digest] = {
            "selector": "latest" if standard else digest,
            "name": pack if standard else _name(path) or digest[:8],
            "rules_version": digest,
            "season": SEASON,
            "source": source,
            "latest": standard,
            "required_extensions": sorted(required_extensions(path)),
        }

    if DEFAULT_DATA_DIR.exists():
        add("base", *_checked(DEFAULT_DATA_DIR, pinned))
    for source, path, digest in _candidates(versions_dir):
        if digest not in versions and digest != pinned:
            add(source, path, digest)
    return list(versions.values())


def _short_selector(rules, pinned, versions_dir, data_dir) -> tuple[str, Path]:
    hexadecimal = re.fullmatch("[a-fA-F0-9]+", rules)
    if hexadecimal and not re.fullmatch("[a-f0-9]{8,63}", rules):
        raise RuleSelectionError("invalid_selector", "规则摘要请使用 8 至 64 位小写十六进制")
    prefix, name = (rules, None) if hexadecimal else ("", rules)
    matches = {}
    if prefix and pinned.startswith(prefix):
        matches[pinned] = DEFAULT_DATA_DIR
    for _, path, digest in _candidates(versions_dir, prefix=prefix, name=name):
        matches.setdefault(digest, path)
    if data_dir is not None:
        path, digest = _checked(Path(data_dir).resolve())
        if (prefix and digest.startswith(prefix)) or (name and _name(path) == name):
            matches[digest] = path
    if not matches:
        raise RuleSelectionError("rules_unavailable", f"未找到已验证的本地规则包 {rules}")
    if len(matches) > 1:
        raise RuleSelectionError(
            "ambiguous_rules",
            f"有多个规则包匹配 {rules}，请指定完整摘要，候选为 {'、'.join(matches)}",
        )
    return next(iter(matches.items()))


def _select_rules(
    rules: str,
    *,
    data_dir: str | Path | None,
    recorded: str | None,
    versions_dir: str | Path | None,
) -> tuple[Path, str]:
    if recorded is not None and not is_digest(recorded):
        raise RuleSelectionError("invalid_recorded", "原记录必须提供完整的小写规则摘要")
    if not _valid_name(rules):
        raise RuleSelectionError("invalid_selector", "请指定规则版本名或摘要，不能传入路径")
    if rules == "auto" and data_dir is not None:
        return _checked(Path(data_dir).resolve(), recorded)

    pinned, pack = _pin()
    chosen = None
    if rules == "auto":
        expected = recorded or pinned
    elif rules in ("latest", "base", pack):
        expected = pinned
    elif is_digest(rules):
        expected = rules
    else:
        expected, chosen = _short_selector(rules, pinned, versions_dir, data_dir)
    if recorded is not None and expected != recorded:
        raise RuleSelectionError(
            "version_mismatch", f"所选规则 {expected} 与原记录 {recorded} 不符，已停止加载"
        )
    if data_dir is not None:
        return _checked(Path(data_dir).resolve(), expected)
    if expected == pinned:
        return _checked(DEFAULT_DATA_DIR, expected)
    if chosen is not None:
        return chosen, expected
    failure = None
    for _, root in _libraries(versions_dir):
        try:
            path = _local(root / expected)  # Only a full, validated digest can be joined.
            if path.exists():
                return _checked(path, expected)
        except RuleSelectionError as exc:
            # The other library may have an intact copy with exactly the same digest.
            failure = exc
    if failure is not None:
        raise failure
    raise RuleSelectionError(
        "rules_unavailable", f"未安装原规则包 {expected}，请恢复该包或指定已核对的本地目录"
    )


def resolve_rules(
    rules: str = "auto",
    *,
    data_dir: str | Path | None = None,
    recorded: str | None = None,
    versions_dir: str | Path | None = None,
) -> Path:
    """Resolve an exact local package. Only callers can supply paths.

    auto honors recorded SHA-256 values, defaulting to the pinned standard pack for new
    games. Select a package by its exact name or a unique 8–64 digit lowercase SHA-256
    prefix. An explicit data_dir pins a directory. A custom versions_dir replaces both
    default libraries. Recorded evidence must agree with every explicit selection.
    """
    return _select_rules(rules, data_dir=data_dir, recorded=recorded, versions_dir=versions_dir)[0]
