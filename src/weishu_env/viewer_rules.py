"""Bind a scene to its immutable rule pack. Browser input never provides a file path."""

from __future__ import annotations

import shutil
from collections.abc import Callable
from pathlib import Path
from random import Random
from tempfile import TemporaryDirectory

from .actions import FIRST_BANDS
from .catalog import DEFAULT_POOL, OpeningCatalog
from .preferences import validate_preferences
from .rules import RuleError, build_rules, verify_rules
from .rules._build import ADAPTER, _cached, _parse_patch
from .rules._bundle import MANIFEST, fingerprint, is_digest, read_json
from .scene import SceneProjector
from .session import DEFAULT_DATA_DIR
from .viewer_dossier import operator_book

_VERSIONS = DEFAULT_DATA_DIR.parent / "viewer-versions"
_OFFLINE_VERSIONS = DEFAULT_DATA_DIR.parent / "versions"
_MAX_PACKS = 12
_MIN_FREE = 256 * 1024 * 1024
_OPERATIONS = frozenset({"add_band", "chess_bonds", "bond_param", "custom_chess", "custom_bond"})


class ViewerError(ValueError):
    """An error that is safe to display in the local browser."""

    def __init__(self, message: str, status: int = 400):
        self.status = status
        super().__init__(message)


def invalid_input(error: ValueError, fallback: str) -> ViewerError:
    message = str(error)
    if (
        not message
        or len(message) > 220
        or not message.isprintable()
        or any(symbol in message for symbol in ("\\", "/", "<", ">", "WinError", "Errno"))
    ):
        message = fallback
    return ViewerError(message, 422)


def validate_draw(request, pool) -> None:
    """The browser supplies a fresh random word, never a claimed winner."""
    if (
        not isinstance(request, dict)
        or request.keys() != {"seed"}
        or type(request["seed"]) is not int
        or not 0 <= request["seed"] < 2**32
    ):
        raise ViewerError("开局抽签只接受 0 到 4294967295 之间的整数种子。")
    if not isinstance(pool, list) or not pool or not all(isinstance(k, str) and k for k in pool):
        raise ViewerError("随机开局需要明确勾选至少一个可用开局。")


def opening_draw(pool: list[str], seed: int) -> dict:
    """Use an ordered, validated pool. Do not use or advance any game RNG."""
    validate_draw({"seed": seed}, pool)
    size = len(pool)
    # The UI rejects the incomplete final block before submission, giving each
    # index exactly the same number of possible words. For directly supplied
    # uint32 experiments, a tail word starts its own deterministic rejection draw.
    limit = (2**32 // size) * size
    index = seed % size if seed < limit else Random(seed).randrange(size)
    return {
        "algorithm": "u32-rejection-v1",
        "seed": seed,
        "pool": list(pool),
        "band": pool[index],
    }


class RuleContext:
    def __init__(self, data_dir: Path):
        self.data_dir = data_dir.resolve()
        self.catalog = OpeningCatalog(self.data_dir)
        self.digest = verify_rules(self.data_dir)
        manifest = self.data_dir / MANIFEST
        self._patch = read_json(manifest).get("patch") if manifest.is_file() else None
        self.projector = SceneProjector(self.data_dir)
        self.operator_book = operator_book(self.data_dir)
        self._skills = {
            skill["effectId"]: skill
            for band in self.catalog.rows.values()
            for skill in band.get("skills") or []
        }
        self._command_info = {
            key: entry.get("desc", "")
            for key, entry in read_json(self.data_dir / "season" / "effects.json").items()
            if entry.get("effectType") == "BAND_SKILL"
        }
        self.modes = sorted(
            (m for m, spec in self.catalog.modes.items() if spec["type"] == "SINGLE"),
            key=lambda m: (
                not m.rsplit("_", 1)[1].isdigit(),
                int(m.rsplit("_", 1)[1]) if m.rsplit("_", 1)[1].isdigit() else m,
            ),
        )

    def strategy_info(self, me, actions=None):
        """Use the observed strategy and current command, including in a forked replay."""
        strategy = me.get("strategy")
        command = me.get("command") or {}
        record = self.catalog.rows.get(strategy)
        if not record:
            return None
        command_key = command.get("effectId")
        skill = self._skills.get(command_key, {})
        # A stage with an upcoming effect is locked, not a passive effect.
        # Upgrades may also carry "next" while the current stage is fully usable.
        locked = skill.get("type") == "NONE" and bool(skill.get("next"))
        unlock = None
        if locked:
            condition = skill.get("unlockType")
            param = (skill.get("unlockParam") or ["?"])[0]
            unlock = {
                "band_skill_load_by_round": f"第 {param} 回合解锁",
                "band_skill_load_by_coin_cost": f"累计花费 {param} 金币解锁",
                "band_skill_load_by_shop_lv": f"商店 {param} 级解锁",
            }.get(condition, "尚未解锁")
        ready = command.get("usable")
        if actions is not None:
            ready = any(a[0] == "useCommand" for a in actions)
        origin_key = command.get("bandId")
        origin = self.catalog.rows.get(origin_key, {})
        match = next(
            (
                c
                for c in (self._patch or {}).get("changes", [])
                if c.get("op") == "add_band" and c.get("band") == strategy
            ),
            {},
        )
        base = self.catalog.rows.get(match.get("template"), record)
        extra = self.catalog.rows.get(match.get("passive"), {})
        return {
            "id": strategy,
            "effect": record.get("effectName"),
            "desc": base.get("desc"),
            "custom": bool(match),
            "extra": extra.get("desc"),
            "commandBand": origin_key if origin else None,
            "commandSource": origin.get("name"),
            "commandDesc": self._command_info.get(command_key)
            if command_key and command_key != record.get("effectId")
            else None,
            "isActive": command.get("type") == "ACTIVE",
            "ready": ready if command.get("type") == "ACTIVE" else None,
            "target": skill.get("targetType"),
            "unlock": unlock,
            "cooldown": command.get("cooldown"),
        }

    def check_mode_seed(self, mode, seed):
        if not isinstance(mode, str) or mode not in self.modes:
            raise ViewerError("请选择当前规则支持的单人难度。")
        if type(seed) is not int or not 0 <= seed < 2**32:
            raise ViewerError("种子必须是 0 到 4294967295 之间的整数。")

    def player_options(self) -> dict:
        options = self.catalog.player_options()
        options["equipment"] = self.projector.item_options()
        options["trainingPool"] = list(
            self.catalog.from_pool(DEFAULT_POOL, "mode_single_1")
            if DEFAULT_POOL.is_file()
            else self.catalog.resolve(FIRST_BANDS, "mode_single_1")
        )
        return options

    def direct_patch(self, base: RuleContext) -> dict | None:
        if self.digest == base.digest or not self._patch:
            return None
        try:
            _check_patch(base, self._patch)
            return _parse_patch(self._patch)
        except (TypeError, ValueError, RecursionError):
            # An offline bundle may contain edits intentionally inaccessible to the editor.
            return None

    def settings(self, band, mode, pool, preferences):
        try:
            allowed = self.catalog.resolve(pool, mode)
            opening = self.catalog.id_for(band)
            normalized = validate_preferences(preferences, self.data_dir)
        except ValueError as exc:
            raise invalid_input(exc, "请检查开局、选择池、干员与盟约设置。") from exc
        if opening not in allowed:
            raise ViewerError("本局开局不在选择池中，或该难度下不可用。", 422)
        return opening, list(allowed), normalized


def _safe_dir(path: Path):
    if path.is_symlink() or path.is_junction() or path.resolve() != path:
        raise ViewerError("版本目录存在重定向，已停止加载。", 409)


def saved_version(digest: str) -> Path | None:
    if not is_digest(digest):
        return None
    for directory in (_VERSIONS, _OFFLINE_VERSIONS):
        _safe_dir(directory)
        path = directory / digest
        _safe_dir(path)
        if path.is_dir():
            return path
    return None


def _path_free(value) -> bool:
    if isinstance(value, dict):
        return all(_path_free(k) and _path_free(v) for k, v in value.items())
    if isinstance(value, list):
        return all(_path_free(v) for v in value)
    if isinstance(value, str):
        return value.isprintable() and not any(mark in value for mark in ("\\", "/", "<", ">"))
    return True


def _check_patch(base: RuleContext, patch) -> None:
    if not isinstance(patch, dict) or patch.get("base_sha256") != base.digest:
        raise ViewerError("基础规则摘要不符，请重新载入编辑器再修改。", 409)
    changes = patch.get("changes")
    if not isinstance(changes, list) or not 1 <= len(changes) <= 12:
        raise ViewerError("自定义版本需要 1 到 12 项规则改动。")
    for change in changes:
        if (
            not isinstance(change, dict)
            or not isinstance(change.get("op"), str)
            or change["op"] not in _OPERATIONS
        ):
            raise ViewerError("仅可增设开局、干员、盟约，或调整干员归属和盟约参数。")
    try:
        if not _path_free(patch):
            raise ViewerError("修改单仅接受可见名称、规则标识和参数，请移除路径及特殊字符。")
    except RecursionError as exc:
        raise ViewerError("修改单嵌套过深。") from exc


def preview(base: RuleContext, patch, validate: Callable[[RuleContext], None]) -> None:
    """Validate editor input against a complete staged version without keeping an invalid pack."""
    if patch is None:
        validate(base)
        return
    _check_patch(base, patch)
    try:
        _safe_dir(_VERSIONS)
        _VERSIONS.mkdir(exist_ok=True)
        _safe_dir(_VERSIONS)
        checked = _parse_patch(patch)
        key = fingerprint({"adapter": ADAPTER, "patch": checked})
        cached = _cached(_VERSIONS, key)
        if cached is not None:
            validate(RuleContext(cached))
            return
        if shutil.disk_usage(_VERSIONS).free < _MIN_FREE:
            raise ViewerError("可用空间不足 256 MiB，暂时无法校验新规则。", 507)
        with TemporaryDirectory(dir=_VERSIONS, prefix=".preview-") as scratch:
            candidate = build_rules(base.data_dir, checked, scratch)
            validate(RuleContext(candidate))
    except RuleError as exc:
        raise invalid_input(exc, "规则校验失败，请核对修改单。") from exc
    except OSError as exc:
        raise ViewerError("暂存校验失败，请检查磁盘空间和目录权限。", 409) from exc


def derive(base: RuleContext, patch, *, prepublish: Callable[[Path], None] | None = None) -> Path:
    _check_patch(base, patch)
    try:
        _safe_dir(_VERSIONS)
        _VERSIONS.mkdir(exist_ok=True)
        _safe_dir(_VERSIONS)
        packs = sum(1 for entry in _VERSIONS.iterdir() if is_digest(entry.name))
        full = packs >= _MAX_PACKS
        low = shutil.disk_usage(_VERSIONS).free < _MIN_FREE
        if full or low:
            # At the cap an exact cached request remains usable. build_rules below
            # still validates the patch schema and the requested base and bundle.
            key = fingerprint({"adapter": ADAPTER, "patch": patch})
            if _cached(_VERSIONS, key) is None:
                if full:
                    raise ViewerError(
                        f"本地已有 {_MAX_PACKS} 个版本。请复用已有修改或先整理版本目录。", 507
                    )
                raise ViewerError("可用空间不足 256 MiB，请先释放空间或选用已有版本。", 507)
        version = build_rules(base.data_dir, patch, _VERSIONS, prepublish=prepublish)
        _safe_dir(version)
        if version.parent != _VERSIONS or not is_digest(version.name):
            raise ViewerError("规则构建未返回有效版本。", 409)
        return version
    except RuleError as exc:
        raise invalid_input(exc, "规则未通过校验，请核对原值、模板和新增项目的标识。") from exc
    except OSError as exc:
        raise ViewerError("无法访问本地版本目录，请检查磁盘空间和目录权限。", 409) from exc
