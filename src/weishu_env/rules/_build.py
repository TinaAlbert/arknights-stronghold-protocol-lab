"""Build isolated, immutable-by-convention directories that simcore can open directly."""

import shutil
from collections.abc import Callable
from pathlib import Path
from tempfile import TemporaryDirectory

from ._bundle import (
    FILES,
    MANIFEST,
    SCHEMA,
    SEASON,
    RuleError,
    digest_files,
    encode,
    fingerprint,
    inspect_bundle,
    is_digest,
    parse_json,
    read_json,
    verify_rules,
)
from ._changes import Changes, validate_changes

ADAPTER = "simcore-0.3.3-r6/4"


def _parse_patch(patch: dict | str | Path) -> dict:
    doc = parse_json(encode(patch), "patch") if isinstance(patch, dict) else read_json(Path(patch))
    if set(doc) != {"schema", "name", "base_sha256", "changes"}:
        raise RuleError("修改单只接受 schema、name、base_sha256、changes 四个字段")
    if type(doc["schema"]) is not int or doc["schema"] != SCHEMA:
        raise RuleError(f"修改单 schema 必须为 {SCHEMA}")
    if not isinstance(doc["name"], str) or not doc["name"].strip():
        raise RuleError("请填写修改单名称")
    if not is_digest(doc["base_sha256"]):
        raise RuleError("base_sha256 必须是原包的完整小写摘要")
    validate_changes(doc["changes"])
    return doc


def _cached(root: Path, request: str) -> Path | None:
    for bundle in root.iterdir():
        if not is_digest(bundle.name) or bundle.is_symlink() or bundle.is_junction():
            continue
        manifest = bundle / MANIFEST
        if manifest.is_symlink() or not manifest.is_file():
            continue
        try:
            meta = read_json(manifest)
        except RuleError:
            # An unrelated damaged build must not disable other experiments.
            # The exact destination is always checked again before reuse.
            continue
        if meta.get("request_sha256") == request:
            verify_rules(bundle)
            return bundle
    return None


def _build(
    base: Path, patch: dict, root: Path, prepublish: Callable[[Path], None] | None = None
) -> Path:
    if root == base or root.is_relative_to(base):
        raise RuleError("输出根目录不能在被修改的规则包内")
    before, original = inspect_bundle(base)
    if patch["base_sha256"] != before:
        raise RuleError(f"基础包摘要不符，当前为 {before}。请先核对来源与旧值")
    request = fingerprint({"adapter": ADAPTER, "patch": patch})
    root.mkdir(parents=True, exist_ok=True)
    cached = _cached(root, request)
    if cached is not None:
        return cached

    changes = Changes(base, original)
    changes.apply(patch["changes"])
    with TemporaryDirectory(dir=root, prefix=".staging-") as staging:
        out = Path(staging) / "package"
        (out / "season").mkdir(parents=True)
        changes.write(out)
        for name in FILES:
            if not (out / name).exists():
                # Hard links would let a later accidental edit corrupt another version.
                shutil.copyfile(base / name, out / name)
        files = digest_files(out)
        if digest_files(base) != original:
            raise RuleError("构建期间基础包发生改变，未发布新版本")
        changed = [k for k in FILES if files[k] != original[k]]
        if not changed:
            raise RuleError("修改单未产生任何变更")
        digest = fingerprint(files)
        manifest = {
            "schema": SCHEMA,
            "season": SEASON,
            "adapter": ADAPTER,
            "patch": patch,
            "request_sha256": request,
            "sha256": digest,
            "files": files,
            "changed": changed,
            "impact": changes.impact,
        }
        manifest["manifest_sha256"] = fingerprint(manifest)
        (out / MANIFEST).write_bytes(encode(manifest, canonical=True))
        if prepublish is not None:
            prepublish(out)
        destination = root / digest
        try:
            out.rename(destination)
        except OSError:
            # Another worker may have finished the same bundle first.
            if destination.is_symlink() or destination.is_junction() or not destination.is_dir():
                raise
            if not (destination / MANIFEST).is_file() or verify_rules(destination) != digest:
                raise RuleError(f"同名目录已存在，内容不符，{destination}") from None
        return destination


def build_rules(
    base_dir: str | Path,
    patch: dict | str | Path,
    output_root: str | Path,
    *,
    prepublish: Callable[[Path], None] | None = None,
) -> Path:
    """Apply a pinned patch and return the version directory for a fresh engine process."""
    try:
        return _build(
            Path(base_dir).resolve(), _parse_patch(patch), Path(output_root).resolve(), prepublish
        )
    except OSError as exc:
        raise RuleError(f"构建规则包失败，{exc}") from exc
