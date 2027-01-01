"""Read-only comparison. Never infer compatibility from a version string alone."""

from pathlib import Path

from . import _members, _openings
from ._bundle import (
    FILES,
    MANIFEST,
    SCHEMA,
    SEASON,
    RuleError,
    digest_files,
    fingerprint,
    is_digest,
    read_json,
    verify_rules,
)
from ._changes import CONFIG_MIN, PARAMETERS, Changes, validate_changes


def _snapshot(directory: Path) -> tuple[dict, str | None, str | None]:
    files = digest_files(directory, inventory=True)
    if (directory / MANIFEST).exists() or is_digest(directory.name):
        verify_rules(directory)
    complete = all(k in files for k in FILES)
    digest = fingerprint({k: files[k] for k in FILES}) if complete else None
    version = None
    if "season/config.json" in files:
        config = read_json(directory / "season/config.json")
        if isinstance(config.get("version"), dict):
            version = config["version"].get("id")
    return files, digest, version


def _recognized(name: str, old: dict, new: dict):
    if name == "season/bands.json":
        yield from _openings.recognized(old, new)
        return
    yield from _members.recognized(name, old, new)
    if name == "season/config.json":
        for path in CONFIG_MIN:
            left, right = old, new
            for key in path:
                if not isinstance(left, dict) or not isinstance(right, dict):
                    break
                left, right = left.get(key), right.get(key)
            else:
                if type(left) is int and type(right) is int and left != right:
                    yield {"op": "config", "path": list(path), "before": left, "after": right}
        return
    for key in sorted(old.keys() & new.keys()):
        left, right = old[key], new[key]
        if not isinstance(left, dict) or not isinstance(right, dict):
            continue
        if name == "season/chess.json":
            if left.get("isDiy") or left.get("isGolden") or key != left.get("baseId"):
                continue
            if left.get("bonds") != right.get("bonds"):
                yield {
                    "op": "chess_bonds",
                    "chess": key,
                    "before": left.get("bonds"),
                    "after": right.get("bonds"),
                }
        elif name == "season/bonds.json":
            a, b = left.get("bb"), right.get("bb")
            if not isinstance(a, dict) or not isinstance(b, dict):
                continue
            for param in sorted(PARAMETERS.get(key, ())):
                if param in a and param in b and a[param] != b[param]:
                    yield {
                        "op": "bond_param",
                        "bond": key,
                        "param": param,
                        "before": a[param],
                        "after": b[param],
                    }


def diff_rules(before: str | Path, after: str | Path) -> dict:
    """Propose recognized edits and verify their byte-level coverage without modifying data."""
    old_dir, new_dir = Path(before).resolve(), Path(after).resolve()
    old, old_id, old_version = _snapshot(old_dir)
    new, new_id, new_version = _snapshot(new_dir)
    changed = sorted(k for k in old.keys() | new.keys() if old.get(k) != new.get(k))
    edits = []
    # A verified patch records its original order, which matters for linked templates.
    # Still rebuild and compare the complete result. Metadata alone proves nothing.
    if (new_dir / MANIFEST).is_file():
        patch = read_json(new_dir / MANIFEST).get("patch")
        if (
            isinstance(patch, dict)
            and patch.get("base_sha256") == old_id
            and isinstance(patch.get("changes"), list)
        ):
            edits = patch["changes"]
    if not edits:
        for name in (
            "season/config.json",
            "season/bands.json",
            "season/bonds.json",
            "season/chess.json",
        ):
            if name in changed and name in old and name in new:
                edits.extend(
                    _recognized(name, read_json(old_dir / name), read_json(new_dir / name))
                )
        if _members.OPS:
            edits = _members.normalize_changes(edits)

    projected = old
    warnings = []
    if old_id is None or new_id is None:
        warnings.append("不完整的 17 项输入，不能生成可用的规则版本")
    if old_version != SEASON or new_version != SEASON:
        warnings.append("跨赛季或未适配的版本，只报告差异")
    if edits and not warnings:
        try:
            validate_changes(edits)
            updater = Changes(old_dir, old)
            updater.apply(edits)
            projected = updater.predicted_files()
        except RuleError as exc:
            warnings.append(f"识别出的修改无法完整应用，{exc}")
    unresolved = sorted(k for k in projected.keys() | new.keys() if projected.get(k) != new.get(k))
    if unresolved:
        warnings.append("待核文件未被已知修改逐字节解释，含排版和关联表差异的可能")
    return {
        "schema": SCHEMA,
        "before_sha256": old_id,
        "after_sha256": new_id,
        "before_season": old_version,
        "after_season": new_version,
        "changed_files": changed,
        "recognized_changes": edits,
        "unverified_files": unresolved,
        "warnings": warnings,
        "exact_rebuild": not warnings,
    }
