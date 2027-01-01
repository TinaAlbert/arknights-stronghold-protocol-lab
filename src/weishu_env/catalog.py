"""Rules own opening identities. Training and the viewer supply independent allowed pools."""

from __future__ import annotations

from collections.abc import Iterable
from pathlib import Path

from .rules._bundle import RuleError, read_json, verify_rules

# These four single-stage passive mechanics are implemented by the reference engine.
# New combinations must be explicitly validated before being offered in the editor.
PASSIVE_TEMPLATES = {
    "band_bonus": "promote_char_extra_award",
    "band_substitute": "sell_char_swap_shop_char",
    "band_cannot": "coin_carry_over",
    "band_fang": "preparation_start_gain_chess_from_round",
}
CUSTOM_PREFIX = "band_custom_"
DEFAULT_POOL = Path(__file__).resolve().parents[2] / "config" / "train-six.json"


def normalize_name(value: str) -> str:
    return value.strip().strip('“”「」"').strip().casefold().replace("缪尔赛斯", "缪尔赛思")


class OpeningCatalog:
    """Load from a specific rule directory, without hardcoding which modes allow a band."""

    def __init__(self, data_dir: Path | str):
        self.root = Path(data_dir)
        self.season = self.root / "season"
        self.modes = read_json(self.season / "config.json")["modes"]
        table = read_json(self.season / "bands.json")
        if not isinstance(self.modes, dict):
            raise RuleError("模式目录应为对象")
        self.rows = {}
        self._names = {}
        for key in sorted(table, key=lambda k: (table[k].get("sortId", 99), k)):
            band = table[key]
            if key != band.get("bandId") or not isinstance(band.get("name"), str):
                raise RuleError(f"开局规则缺少身份或名称，{key}")
            self.rows[key] = band
            self._names.setdefault(normalize_name(band["name"]), []).append(key)

    def id_for(self, value: str) -> str:
        if not isinstance(value, str) or not value.strip():
            raise RuleError("开局名称或 ID 必须是非空字符串")
        if value in self.rows:
            return value
        keys = self._names.get(normalize_name(value), [])
        if not keys:
            raise RuleError(f"未知开局 {value}，请查看当前版本目录")
        if len(keys) != 1:
            raise RuleError(f"同名开局 {value}，请改用稳定 ID")
        return keys[0]

    def _allowed(self, band: dict, mode: str) -> bool:
        if mode not in self.modes:
            raise RuleError(f"未知模式 {mode}")
        kinds = band.get("modeTypeList")
        return mode not in (band.get("inactiveModeIds") or []) and (
            kinds is None or self.modes[mode]["type"] in kinds
        )

    def entries(self, mode: str) -> list[dict]:
        output = []
        for key, band in self.rows.items():
            enabled = self._allowed(band, mode)
            output.append(
                {
                    "id": key,
                    "name": band["name"],
                    "enabled": enabled,
                    "command": band.get("effectName"),
                    "hp": band["totalHp"],
                    "custom": key.startswith(CUSTOM_PREFIX),
                    "disabledModes": [m for m in self.modes if not self._allowed(band, m)],
                    "reason": None if enabled else "当前模式规则禁用",
                    "canCombine": self.can_combine(band),
                    "compatiblePassives": self.compatible_passives(band),
                    "limits": self.command_limits(band),
                }
            )
        return output

    def compatible_passives(self, band: dict) -> list[str]:
        """A matching effect key already present in the template must never be added twice."""
        if not self.can_combine(band):
            return []
        taken = {b["key"] for row in [band, *band["skills"]] for b in row.get("buffs", [])}
        result = []
        for key, effect in PASSIVE_TEMPLATES.items():
            extra = self.rows.get(key)
            if not extra or effect in taken or extra.get("modeTypeList") is not None:
                continue
            stages = extra.get("skills", [])
            if (
                len(stages) == 1
                and stages[0].get("type") == "PASSIVE"
                and {item["key"] for item in stages[0].get("buffs", [])} == {effect}
                and not taken.intersection(item["key"] for item in extra.get("buffs", []))
            ):
                result.append(key)
        return result

    @staticmethod
    def command_limits(band: dict) -> dict | None:
        """Show controls only when the corresponding engine command has fixed limits."""
        skills = band.get("skills") or []
        if len(skills) != 1:
            return None
        skill = skills[0]
        if (
            skill["type"] != "ACTIVE"
            or skill["availType"] not in ("ROUND_RESET", "ALL_LIMIT")
            or any(b["key"].startswith("skill_cost_") for b in skill.get("buffs", []))
        ):
            return None
        return {"cost": skill["cost"], "uses": skill["availCount"], "period": skill["availType"]}

    @staticmethod
    def can_combine(band: dict) -> bool:
        # The extra effect attaches to the command. An opening which immediately discards
        # that command would give a misleading result.
        return (
            not band["bandId"].startswith(CUSTOM_PREFIX)
            and bool(band.get("skills"))
            and not any(
                b.get("key") == "gain_band_skill_from_pool_in_prep" for b in band.get("buffs", [])
            )
        )

    def resolve(self, values: Iterable[str] | None, mode: str) -> tuple[str, ...]:
        if values is None:
            requested = [k for k, b in self.rows.items() if self._allowed(b, mode)]
        else:
            if isinstance(values, (str, bytes, dict)) or not isinstance(values, Iterable):
                raise RuleError("选择池应为开局列表")
            requested = [self.id_for(v) for v in values]
        if not requested or len(requested) != len(set(requested)):
            raise RuleError("选择池须非空，且同一开局只能出现一次")
        for key in requested:
            if not self._allowed(self.rows[key], mode):
                raise RuleError(f"{self.rows[key]['name']} 在 {mode} 中禁用，请调整选择池或模式")
        return tuple(requested)

    def from_pool(self, path: str | Path, mode: str) -> tuple[str, ...]:
        doc = read_json(Path(path))
        if (
            set(doc) != {"schema", "name", "bands"}
            or type(doc["schema"]) is not int
            or doc["schema"] != 1
            or not isinstance(doc["name"], str)
            or not doc["name"].strip()
            or not isinstance(doc["bands"], list)
        ):
            raise RuleError("选择池需要 schema=1、名称 name 和开局列表 bands")
        return self.resolve(doc["bands"], mode)

    def player_options(self) -> dict:
        """Return only public setup fields needed by the local editor."""
        from .rules import _members
        from .rules._changes import PARAMETERS
        from .scene import PROFESSIONS
        from .viewer_effects import display_bond, display_loadout, plain_text

        openings = self.entries("mode_single_1")
        for item in openings:
            source = self.rows[item["id"]]
            item.update(iconId=source.get("iconId"), desc=plain_text(source.get("desc")))
        bonds = read_json(self.season / "bonds.json")
        cards = read_json(self.season / "chess.json")
        operators = []
        for key, p in cards.items():
            if (
                p.get("isDiy")
                or p.get("isGolden")
                or p.get("isHidden")
                or p.get("visible") is False
                or key != p.get("baseId")
            ):
                continue
            promoted = cards.get(p["goldenId"], {})
            operators.append(
                {
                    "id": key,
                    "name": p.get("name", key),
                    "bonds": p["bonds"],
                    "tier": p["tier"],
                    "profession": PROFESSIONS.get(p.get("profession")),
                    "price": p["price"],
                    "sellPrice": p["sellPrice"],
                    **display_loadout(p, promoted),
                }
            )
        return {
            "sha256": verify_rules(self.root),
            "bands": openings,
            "passiveTemplates": [k for k in PASSIVE_TEMPLATES if k in self.rows],
            "operatorTemplates": _members.template_options(self.root) if _members.OPS else [],
            "operators": operators,
            "bonds": [
                {
                    "id": k,
                    "name": b["name"],
                    "thresholds": b.get("thresholds"),
                    **display_bond(b),
                    "params": {
                        p: b["bb"][p] for p in sorted(PARAMETERS.get(k, ())) if p in b.get("bb", {})
                    },
                }
                for k, b in bonds.items()
                if b.get("isHide") is not True
            ],
        }
