"""Identity of a simcore season directory. No environment state or path enters the digest."""

import hashlib
import json
import math
import re
from pathlib import Path

SEASON = "act3autochess@V3_1_1"
TABLES = (
    "backups",
    "bands",
    "bonds",
    "bosses",
    "chess",
    "choices",
    "config",
    "effects",
    "enemies",
    "factions",
    "garrisons",
    "items",
    "stages",
    "tokens",
    "tuning",
    "waves",
)
FILES = ("battle.json", *(f"season/{key}.json" for key in TABLES))
MANIFEST = "weishu-rules.json"
SCHEMA = 1
_PROJECT = Path(__file__).resolve().parents[3]


class RuleError(ValueError):
    """A missing or inconsistent rule would make the experiment irreproducible."""


def _object(pairs: list[tuple]) -> dict:
    obj = dict(pairs)
    if len(obj) != len(pairs):
        raise RuleError("JSON 中存在重复字段")
    return obj


def _number(value: str) -> float:
    number = float(value)
    if not math.isfinite(number):
        raise RuleError(f"数值必须有限，收到 {value}")
    return number


def parse_json(data: bytes, source: str) -> dict:
    try:
        doc = json.loads(
            data, object_pairs_hook=_object, parse_constant=_number, parse_float=_number
        )
    except (ValueError, RecursionError) as exc:
        raise RuleError(f"无法解析 {source}，{exc}") from exc
    if not isinstance(doc, dict) or not doc:
        raise RuleError(f"{source} 应为非空 JSON 对象")
    return doc


def read_json(path: Path) -> dict:
    try:
        return parse_json(path.read_bytes(), str(path))
    except OSError as exc:
        raise RuleError(f"无法读取 {path}，{exc}") from exc


def encode(obj: dict, *, canonical: bool = False) -> bytes:
    # Simcore preserves map order. Only metadata, never gameplay tables, is sorted.
    try:
        return json.dumps(
            obj, ensure_ascii=False, allow_nan=False, sort_keys=canonical, separators=(",", ":")
        ).encode("utf-8")
    except (TypeError, ValueError, RecursionError) as exc:
        raise RuleError(f"规则无法序列化，{exc}") from exc


def fingerprint(obj: dict) -> str:
    return hashlib.sha256(encode(obj, canonical=True)).hexdigest()


def is_digest(value) -> bool:
    return isinstance(value, str) and re.fullmatch("[0-9a-f]{64}", value) is not None


def digest_files(directory: Path, *, inventory: bool = False) -> dict[str, str]:
    files = {}
    try:
        folder = directory / "season"
        if folder.is_symlink() or folder.is_junction():
            raise RuleError(f"season 目录不可指向其他位置，收到 {folder}")
        names = FILES
        if inventory:
            if not folder.is_dir():
                raise RuleError(f"找不到赛季规则目录，{folder}")
            names = tuple(
                sorted(
                    {
                        *(f"season/{p.name}" for p in folder.glob("*.json")),
                        *(["battle.json"] if (directory / "battle.json").exists() else []),
                    }
                )
            )
        for name in names:
            path = directory / name
            if path.is_symlink() or not path.is_file():
                raise RuleError(f"规则文件缺失或为链接，{path}")
            with path.open("rb") as source:
                files[name] = hashlib.file_digest(source, "sha256").hexdigest()
    except OSError as exc:
        raise RuleError(f"读取规则文件失败，{exc}") from exc
    return files


def rules_digest(data_dir: Path | str) -> str:
    """Return a stable SHA-256 of the paths and contents of the 17 engine inputs."""
    return fingerprint(digest_files(Path(data_dir)))


def inspect_bundle(directory: Path) -> tuple[str, dict[str, str]]:
    files = digest_files(directory)
    digest = fingerprint(files)
    if directory == (_PROJECT / "data/base").resolve():
        lock = read_json(_PROJECT / "config/engine.lock.json")
        if lock.get("rules_sha256") != digest or lock.get("season") != SEASON:
            raise RuleError("data/base 与 config/engine.lock.json 不符，原始规则包不可就地修改")
    config = read_json(directory / "season/config.json")
    version = config.get("version")
    if not isinstance(version, dict) or version.get("id") != SEASON:
        raise RuleError(f"当前适配器只支持 {SEASON}，其他赛季需先适配")
    manifest = directory / MANIFEST
    named = is_digest(directory.name)
    if named and digest != directory.name:
        raise RuleError("目录名与规则内容摘要不一致，拒绝使用")
    if manifest.is_symlink() or (named and not manifest.is_file()):
        raise RuleError(f"规则清单缺失或为链接，{manifest}")
    if manifest.exists():
        meta = read_json(manifest)
        if (
            type(meta.get("schema")) is not int
            or meta["schema"] != SCHEMA
            or meta.get("season") != SEASON
        ):
            raise RuleError("清单格式或赛季与当前适配器不一致")
        if meta.get("files") != files or meta.get("sha256") != digest:
            raise RuleError("规则文件与清单不一致，拒绝使用")
        seal = meta.pop("manifest_sha256", None)
        if seal != fingerprint(meta):
            raise RuleError("规则清单内容与自身摘要不一致")
        request = {"adapter": meta.get("adapter"), "patch": meta.get("patch")}
        if meta.get("request_sha256") != fingerprint(request):
            raise RuleError("清单与生成请求不一致")
    return digest, files


def verify_rules(data_dir: Path | str) -> str:
    """Check the project's pin or the generated manifest. Other raw packs are only identified."""
    return inspect_bundle(Path(data_dir).resolve())[0]
