"""Keep untouched battle records byte-for-byte on the pinned compact r6 export."""

import hashlib
import re
from collections.abc import Iterator
from copy import deepcopy
from pathlib import Path

from ._bundle import SEASON, RuleError, encode, parse_json

# Only trust byte offsets on this exact export. Any other JSON uses the normal parser.
_R6 = "080640c0f68883f2bb36fe6e605f15e33dca1bfd3a198fcfc8b3cd9f5a448dbd"
_ROW = re.compile(rb'\{"type":"(?:chess|token)","id":"[^"]+","golden":')


class BattleTable:
    """Materialize selected loadouts and the small effect table, never all 20,375 r6 rows."""

    def __init__(self, path: Path, digest: str):
        self.raw = path.read_bytes()
        if hashlib.sha256(self.raw).hexdigest() != digest:
            raise RuleError("读取过程中 battle.json 已改变")
        self.changed: dict[int, dict] = {}
        self.added_units: dict[str, dict] = {}
        self.added_defs: list[dict] = []
        self.offsets: list[int] = []
        if digest == _R6:
            begin = self.raw.index(b'"defs":[') + len(b'"defs":[')
            end = self.raw.index(b'],"tokenDefaults":', begin)
            self.effect_start = self.raw.index(b',"effect":', end) + len(b',"effect":')
            self.effect_end = self.raw.index(b',"bottomUp":', self.effect_start)
            metadata = self.raw[:begin] + self.raw[end:]
            self.data = parse_json(metadata, "battle.json")
            self.offsets = [m.start() for m in _ROW.finditer(self.raw, begin, end)]
            if len(self.offsets) != 20375 or self.offsets[0] != begin:
                raise RuleError("r6 战斗定义索引与适配器不一致")
            self.offsets.append(end + 1)
        else:
            # Includes patches layered onto a previous build. Do not infer array offsets
            # from an unrecognized JSON layout.
            self.data = parse_json(self.raw, "battle.json")
            self.raw = b""
        if self.data.get("format") != 2 or self.data.get("version") != SEASON:
            raise RuleError("战斗定义格式或赛季不匹配")

    @property
    def effect(self) -> dict:
        return self.data["effect"]

    def _row(self, index: int, *, edit=True) -> dict:
        if type(index) is not int or index < 0:
            raise RuleError("无效的干员战斗定义索引")
        if not self.offsets:
            return self.data["defs"][index]
        if index >= len(self.offsets) - 1:
            return self.added_defs[index - (len(self.offsets) - 1)]
        if index not in self.changed:
            raw = self.raw[self.offsets[index] : self.offsets[index + 1] - 1]
            row = parse_json(raw, f"战斗定义 {index}")
            if not edit:
                return row
            self.changed[index] = row
        return self.changed[index]

    def derive_member(
        self, template: str, target: str, name: str, bonds: list[str], stats: dict
    ) -> int:
        """Give every alternate loadout its own definition and retain the authored skill key."""
        units = self.data["units"]
        effects = self.effect["units"]
        if target in units or target in effects:
            raise RuleError(f"{target} 已有战斗记录")
        package = deepcopy(units[template])
        if package.get("standIn") is not None or not package["rows"]:
            raise RuleError("暂不支持带替身或缺少战斗定义的模板")
        indices = {}
        for slot in package["rows"]:
            if not isinstance(slot, dict) or slot.get("attached") or slot.get("summons"):
                raise RuleError("存在未适配的召唤、附属或空战斗定义")
            source = slot["index"]
            if source not in indices:
                definition = deepcopy(self._row(source, edit=False))
                if (
                    definition["type"] != "chess"
                    or definition["id"] != template
                    or definition["bonds"] != effects[template]["synergies"]
                    or not definition.get("kitKey")
                    or definition.get("customKit")
                    or definition.get("tokens")
                ):
                    raise RuleError(f"{template} 战斗定义或技能绑定不兼容")
                definition.update(id=target, name=name, bonds=list(bonds))
                definition["stats"].update(stats)
                if self.offsets:
                    indices[source] = len(self.offsets) - 1 + len(self.added_defs)
                    self.added_defs.append(definition)
                else:
                    indices[source] = len(self.data["defs"])
                    self.data["defs"].append(definition)
            slot["index"] = indices[source]
        units[target] = package
        self.added_units[target] = package
        effects[target] = deepcopy(effects[template])
        effects[target]["synergies"] = list(bonds)
        return len(indices)

    def replace_membership(self, chess: str, before: list, after: list) -> int:
        packed = self.data["units"][chess]
        rows = list(packed["rows"])
        if packed.get("standIn") is not None:
            rows.append(packed["standIn"])
        indices = {item["index"] for item in rows if item is not None}
        if not indices or self.effect["units"][chess]["synergies"] != before:
            raise RuleError(f"{chess} 战斗索引缺失或盟约归属不一致")
        for index in indices:
            row = self._row(index)
            if row["id"] != chess or row["bonds"] != before:
                raise RuleError(f"{chess} 的战斗定义 {index} 与赛季归属不一致")
            row["bonds"] = after
        self.effect["units"][chess]["synergies"] = after
        return len(indices)

    def parts(self) -> Iterator[bytes | memoryview]:
        """Yield identical chunks for materialization and read-only comparison."""
        if not self.offsets:
            yield encode(self.data)
            return
        source = memoryview(self.raw)
        pos = 0
        if self.added_units:
            # r6 puts the units object directly before defs. Keep every original byte
            # and index, appending only the new keys and their independent loadouts.
            pos = self.offsets[0] - len(b'},"defs":[')
            if self.raw[pos : self.offsets[0]] != b'},"defs":[':
                raise RuleError("战斗单位表边界与 r6 不符")
            yield source[:pos]
            yield b","
            yield encode(self.added_units)[1:-1]
        for index, row in sorted(self.changed.items()):
            yield source[pos : self.offsets[index]]
            yield encode(row)
            pos = self.offsets[index + 1] - 1
        if self.added_defs:
            end = self.offsets[-1] - 1
            yield source[pos:end]
            for definition in self.added_defs:
                yield b","
                yield encode(definition)
            pos = end
        yield source[pos : self.effect_start]
        yield encode(self.effect)
        yield source[self.effect_end :]
