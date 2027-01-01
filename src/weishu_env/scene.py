"""Allowlisted, human-readable snapshots of an offline decision or a terminal report."""

from __future__ import annotations

import json
from copy import deepcopy
from math import isfinite
from pathlib import Path

from .actions import Action
from .session import DEFAULT_DATA_DIR
from .viewer_identity import FigureIndex
from .viewer_items import ItemDetails
from .viewer_stats import UnitStats, distinct_skill_range

_PHASES = {
    "bond": "选择盟约组",
    "info": "查看战场",
    "band": "选择开局",
    "diy": "配置干员",
    "card": "选择卡牌",
    "prep": "休整期",
    "result": "结算",
}
PROFESSIONS = {
    "MEDIC": "医疗",
    "PIONEER": "先锋",
    "TANK": "重装",
    "SUPPORT": "辅助",
    "SPECIAL": "特种",
    "CASTER": "术师",
    "SNIPER": "狙击",
    "WARRIOR": "近卫",
}
_DIRECTION = {"UP": "上", "RIGHT": "右", "DOWN": "下", "LEFT": "左"}
_ACTIONS = {
    "pickBondGroup": "选择盟约组",
    "infoReady": "确认战场信息",
    "pickBand": "选择开局",
    "skipBand": "跳过开局选择",
    "pickDiy": "确认干员配置",
    "pickCard": "选取卡牌",
    "pickPersonalChoice": "选择个人奖励",
    "pickCommand": "选择指令",
    "pickReward": "领取奖励",
    "end": "结束休整，进入战斗",
    "buy": "购买",
    "freeze": "锁定商店",
    "refresh": "刷新商店",
    "levelUp": "升级商店",
    "useCommand": "使用指令",
    "sell": "出售",
    "destroy": "销毁",
    "equip": "装备",
    "deploy": "部署",
    "move": "移动",
    "turn": "转向",
    "withdraw": "撤回",
    "reorder": "整理手牌",
    "layout": "调整站位",
}


def _at(seq, index):
    return seq[index] if isinstance(index, int) and seq and 0 <= index < len(seq) else None


_FIELDS = ("normal", "bossL", "bossR")
_TILE_KINDS = {
    "tile_start": "spawn",
    "tile_end": "goal",
    "tile_telin": "portal_in",
    "tile_telout": "portal",
    "tile_forbidden": "blocked",
    "tile_wall": "high",
    "tile_fence_bound": "ground",
    "tile_road": "path",
    "tile_floor": "floor",
    "tile_infection": "infection",
    "tile_mire": "mire",
    "tile_duel_grassland": "grass",
    "tile_speedup": "speedup",
}


def _local_cell(field: str | None, pos: object) -> tuple[int, int] | None:
    """Project a published stage point into the seat's action coordinates (match/board.rs)."""
    if field not in _FIELDS or not isinstance(pos, list) or len(pos) != 2:
        return None
    if any(type(n) is not int for n in pos):
        return None
    row, col = pos
    if field != "normal":
        row += 7
    if field == "bossR":
        col = 20 - col
    return (row, col) if 9 <= row <= 12 and 2 <= col <= 10 else None


def _terrain(stage: dict, field: str) -> list[dict]:
    # These are static, publicly visible terrain features, not a wave or a path prediction.
    # Never project hidden device aliases, scripts, modifiers, mapChars or arbitrary strings.
    devices = {}
    for device in stage.get("devices") or []:
        if not isinstance(device, dict):
            continue
        if device.get("hidden") is not False or device.get("active", True) is not True:
            continue
        cell = _local_cell(field, device.get("pos"))
        role = device.get("role")
        if cell and role in ("crate", "platform", "mound", "waterPlatform"):
            devices[cell] = role
    rows = stage.get("rows", [])
    legend = stage.get("tiles", {})
    terrain = []
    for row in range(9, 13):
        line = _at(rows, row if field == "normal" else row - 7)
        for col in range(11):
            key = _at(line, 20 - col if field == "bossR" else col)
            tile = legend.get(key, {})
            kind = _TILE_KINDS.get(tile.get("tileKey"), "unknown")
            cell = {"row": row, "col": col, "kind": kind}
            if kind != "unknown":
                if tile.get("height") in ("LOW", "HIGH"):
                    cell["height"] = tile["height"]
                if tile.get("passable") in ("ALL", "FLY_ONLY", "NONE"):
                    cell["passable"] = tile["passable"]
            if (row, col) in devices:
                cell["device"] = devices[row, col]
            terrain.append(cell)
    return terrain


def _boss_starts(enemies: list) -> list[dict]:
    """Use the same disclosed, seat-local entrances as the individual enemy rows."""
    points = {
        (cell["row"], cell["col"])
        for enemy in enemies
        if enemy["boss"] and (cell := enemy["entry"])
    }
    return [{"row": r, "col": c} for r, c in sorted(points)]


def _bond_ids(value: object) -> list[str] | None:
    """Missing or malformed evidence is not an explicitly empty restriction list."""
    if isinstance(value, list) and all(isinstance(k, str) and k for k in value):
        return list(value)
    return None


def _bond_groups(choice: dict) -> list[list[str]]:
    groups = choice.get("groups")
    if choice.get("kind") != "bond" or not isinstance(groups, list):
        return []
    # A damaged entry must not shift the index of the next public choice.
    options = [ids for group in groups if (ids := _bond_ids(group)) is not None]
    return options if len(options) == len(groups) else []


def _preview_number(value: object) -> int | float | None:
    if type(value) is int or (type(value) is float and isfinite(value)):
        return value if value >= 0 else None
    return None


def _changes(old: dict, new: dict) -> list[str]:
    if not old or old.get("seat") != new["seat"]:
        return []
    updates = []
    battle = new["last_battle"]
    if battle and battle != old.get("last_battle") and battle["leaks"] is not None:
        updates.append(f"第 {battle['round']} 回合漏怪 {battle['leaks']:g}")
    for key, label in (
        ("lp", "生命"),
        ("funds", "资金"),
        ("pending_funds", "待结算"),
        ("shop_level", "商店等级"),
        ("free_refreshes", "免费刷新"),
        ("refresh_price", "刷新价格"),
    ):
        before, after = old.get(key), new.get(key)
        if before is not None and after is not None and before != after:
            updates.append(f"{label} {before:g} → {after:g}")
    if new["command"] and old.get("command") != new["command"]:
        updates.append(f"指令变为{new['command']}")
    elif (
        old.get("uses_left") is not None
        and new.get("uses_left") is not None
        and old["uses_left"] != new["uses_left"]
    ):
        updates.append(f"指令余次 {old['uses_left']:g} → {new['uses_left']:g}")
    if (
        old.get("shop_frozen") is not None
        and new.get("shop_frozen") is not None
        and old["shop_frozen"] != new["shop_frozen"]
    ):
        updates.append("商店已锁定" if new["shop_frozen"] else "商店已解锁")
    for key, label in (("board", "场上"), ("hand", "手牌")):
        before, after = len(old.get(key, [])), len(new[key])
        if before != after:
            updates.append(f"{label} {before} → {after}")
    prior = {b["id"]: b for b in old.get("bonds", [])}
    for bond in new["bonds"]:
        before = prior.pop(bond["id"], {})
        if (
            bond["active"] is not None
            and before.get("active", False) is not None
            and bond["active"] != before.get("active", False)
        ):
            updates.append(("激活" if bond["active"] else "失活") + bond["name"])
        if (
            bond["layers"] is not None
            and before.get("layers", 0) is not None
            and bond["layers"] != before.get("layers", 0)
        ):
            updates.append(f"{bond['name']} {before.get('layers', 0):g} → {bond['layers']:g} 层")
    updates.extend("失活" + b["name"] for b in prior.values() if b["active"])
    return updates


class SceneProjector:
    """Build a display snapshot, never a policy input or a new simulator state.

    Use the same data directory as the session or recording. Descriptions and static
    terrain are looked up in this version only. Do not use wave schedules to infer
    anything missing from the acting seat's observation.
    """

    def __init__(self, data_dir: str | Path = DEFAULT_DATA_DIR):
        season = Path(data_dir) / "season"

        def read(table):
            return json.loads((season / f"{table}.json").read_bytes())

        def names(table):
            return {key: v["name"] for key, v in read(table).items() if v.get("name")}

        configuration = read("config")
        self._modes = configuration["modes"]
        self._bands = read("bands")
        self._bonds = names("bonds")
        self._bosses = names("bosses")
        self._enemies = names("enemies")
        self._effects = names("effects")
        self._chess = read("chess")
        self._economy = configuration.get("economy", {})
        self._unit_stats = UnitStats(self._chess)
        self._items = read("items")
        self._item_details = ItemDetails(self._items, self._bonds)
        tokens = read("tokens")
        self._tokens = {k: v["name"] for k, v in tokens.items() if v.get("name")}
        # Older scene-only exports may omit the alternate roster.
        backups = read("backups") if (season / "backups.json").is_file() else {}
        self._figures = FigureIndex(self._chess, tokens, backups)
        stages = read("stages")
        self._maps = {key: s.get("name") for key, s in stages.items()}
        self._terrain = {
            (key, field): _terrain(s, field) for key, s in stages.items() for field in _FIELDS
        }
        # Legacy one-field maps can lack deployField. A multi-field map must specify a side.
        self._single_fields = {
            key for key, s in stages.items() if not any((s.get("rows") or [])[2:6])
        }
        self._unknown_terrain = _terrain({}, "normal")

    def item_options(self) -> list[dict]:
        """Return only the public base identities needed by the viewer's portrait index."""
        return self._item_details.options()

    def boss_name(self, published_id: str | None) -> str | None:
        """Translate an already visible ID. An unseen boss must stay unknown."""
        return self._bosses.get(published_id) if published_id else None

    def _item_hidden(self, card: dict) -> bool:
        item = card.get("kind") == "item" or card.get("id") in self._items
        return item and not self._item_details.visible(card)

    def _name(self, card: dict) -> str:
        key = card.get("id")
        if self._item_hidden(card):
            return "未知装备"
        data = self._chess.get(key) or self._items.get(key) or {}
        # Resolve the same public identity for pre-action labels and projected cards.
        alternate = card.get("standIn") or card.get("standInFor") or data.get("isDiy")
        if (alternate or card.get("kind") == "token") and (
            figure := self._figures.resolve(card, data)
        ):
            return figure.name
        return (
            card.get("name")
            or data.get("name")
            or self._tokens.get(key)
            or self._effects.get(card.get("effectId"))
            or key
            or "未知卡片"
        )

    def promotes(self, card: dict, owned: list[dict]) -> bool:
        """Conservative public-copy check, separate from the authoritative legal menu."""
        if card.get("kind") != "chess" or card.get("golden") or not card.get("selectable"):
            return False
        key = card.get("id")
        spec = self._chess.get(key) or {}
        base = spec.get("baseId") or key
        if not spec or spec.get("isGolden") or spec.get("isDiy"):
            return False
        golden = self._chess.get(base, {}).get("goldenId")
        if not self._chess.get(golden, {}).get("isGolden"):
            return False
        need = spec.get("upgradeNum")
        if type(need) is not int or need <= 0:
            need = (self._economy.get("mergeCountOverrides") or {}).get(
                key, self._economy.get("mergeCount")
            )
        if type(need) is not int or need <= 1:
            return False
        matching = {
            p["uid"]
            for p in owned
            if p.get("kind") == "chess"
            and p.get("base_id") == base
            and not p.get("golden")
            and type(p.get("uid")) is int
        }
        return len(matching) + 1 >= need

    def _card(self, card: dict, slot: int) -> dict:
        key = card.get("id")
        kind = card.get("kind") or ("item" if key in self._items else "chess")
        data = self._chess.get(key) or self._items.get(key) or {}
        figure = self._figures.resolve(card, data)
        loadout = card.get("loadout") or {}
        index = loadout.get("skillIndex")
        if type(index) is not int or index < 0:
            index = None
        skills = [
            s
            for i, s in enumerate(data.get("skills") or [])
            if isinstance(s, dict) and index is not None and s.get("index", i) == index
        ]
        skill = skills[0] if len(skills) == 1 else {}
        module_id = loadout.get("moduleId")
        module = data.get("module") or {}
        module_name = (
            module.get("name") if module_id and module.get("id") == module_id else module_id
        )
        if module_id == "none":
            module_name = "不装备"
        elif module_id:
            module_name = next(
                (
                    m["name"]
                    for m in data.get("modules") or []
                    if m.get("uniEquipId") == module_id and m.get("name")
                ),
                module_name,
            )
        position = card.get("position") or (data.get("position") or "").lower() or None
        item_detail = self._item_details.project(card) if kind == "item" else None
        base_stats, base_range = self._unit_stats.project(card) if kind == "chess" else (None, None)
        base_id = data.get("baseId", key) if kind == "chess" else None
        if item_detail:
            base_id = item_detail["base_id"]
        items = card.get("items") if self._item_details.visible(card) else None
        equipped, item_uids = [], []
        for item in items if isinstance(items, list) else []:
            if (detail := self._item_details.project(item)) is None:
                continue
            equipped.append(detail)
            uid = item.get("uid") if isinstance(item, dict) else None
            item_uids.append(uid if type(uid) is int else None)
        capacity = None
        if kind == "chess" and isinstance(items, list) and len(items) == len(equipped):
            capacity = card.get("equipCapacity")
        return {
            "id": key,
            "base_id": base_id,
            **({"figure_id": figure.id} if figure else {}),
            "name": figure.name if figure and not card.get("name") else self._name(card),
            "kind": kind,
            "slot": slot,
            "uid": card.get("uid"),
            "tier": card.get("tier", data.get("tier")),
            "golden": bool(card.get("golden", data.get("isGolden"))),
            "price": card.get("price"),
            "sell_price": card.get("sellPrice"),
            "sold": bool(card.get("sold")),
            "frozen": bool(card.get("frozen")),
            "row": card.get("row"),
            "col": card.get("col"),
            "dir": card.get("dir"),
            "position": position,
            "profession": PROFESSIONS.get(figure.profession if figure else data.get("profession")),
            "base_stats": base_stats,
            "base_range": base_range,
            "skill_range": distinct_skill_range(skill, base_range, index),
            "bonds": [self._bonds.get(b, b) for b in card.get("bonds", data.get("bonds")) or []],
            "bond_ids": list(card.get("bonds", data.get("bonds")) or []),
            "items": [item["name"] for item in equipped],
            "item_details": equipped,
            "item_uids": item_uids,
            "item_detail": item_detail,
            "equip_capacity": capacity if type(capacity) is int and capacity >= 0 else None,
            "skill": index + 1 if index is not None else None,
            "skill_name": skill.get("name"),
            "module": module_name,
            "module_id": module_id,
        }

    def _cards(self, cards: list | None) -> list[dict]:
        return [
            self._card(c, i) for i, c in enumerate(cards or []) if c and not self._item_hidden(c)
        ]

    def _bond(self, bond: dict) -> dict:
        key = bond["bondId"]
        return {
            "id": key,
            "name": self._bonds.get(key, key),
            "count": _preview_number(bond.get("count")),
            "layers": _preview_number(bond.get("layers")),
            "active": bond.get("active") if type(bond.get("active")) is bool else None,
            # The mode's inactive rows are distinct from the deck's draw restrictions.
            # A final report may omit off, so absence must not imply a live bond.
            "off": bond.get("off") if type(bond.get("off")) is bool else None,
            "tier": _preview_number(bond.get("tier")),
        }

    def _enemy(self, enemy: dict, field: str | None = None) -> dict:
        key = enemy.get("enemyKey") if isinstance(enemy.get("enemyKey"), str) else None
        gate = enemy.get("gate") if isinstance(enemy.get("gate"), str) else None
        boss = enemy.get("boss") is True
        # waves.rs::preview_spawns publishes exact coordinates only for leaders.
        # A leader's declared gate can differ from its precise map marker.
        point = _local_cell(field, enemy.get("start")) if boss else None
        declared = (gate or "").strip().casefold()
        if declared in ("upper", "lower"):
            lane = declared
        elif point or declared not in ("", "unknown", "none", "?", "n/a", "未知"):
            lane = "other"
        else:
            lane = None
        count = _preview_number(enemy.get("count"))
        source = enemy.get("source")
        return {
            "id": key,
            "name": self._enemies.get(key, key or "未知敌人"),
            "count": count if count is not None and count.is_integer() else None,
            "gate": gate,
            "lane": lane,
            "entry": {"row": point[0], "col": point[1]} if point else None,
            "source": source if source in ("wave", "bounty") else None,
            "time": _preview_number(enemy.get("t")),
            "boss": boss,
            "elite": bool(enemy.get("elite")),
            "fly": bool(enemy.get("fly")),
        }

    def _choices(self, choice: dict) -> list[str]:
        if choice.get("kind") == "bond":
            return ["、".join(self._bonds.get(b, b) for b in g) for g in _bond_groups(choice)]
        return [self._name(c) for c in choice.get("cards") or []]

    def action_label(self, action: Action | None, view: dict | None = None) -> str:
        """Label one action against its *pre-action* view or projected snapshot."""
        if not action:
            return "初始局面"
        name, *args = action
        verb = _ACTIONS.get(name, "其他操作")
        view = view or {}
        obs = view.get("observation") or {}
        me = obs.get("self") or view
        shop = me.get("shop", {})
        arg = _at(args, 0)

        def piece(uid):
            # Use the pre-action positions. A saved branch, a live selection and its
            # history must keep two copies of the same operator distinguishable.
            for zone in ("hand", "board", "temp"):
                for pos, card in enumerate(me.get(zone) or []):
                    if card and card.get("uid") == uid:
                        label = self._name(card)
                        if self._item_hidden(card) or not any(
                            other
                            and other.get("uid") != uid
                            and not self._item_hidden(other)
                            and self._name(other) == label
                            for source in ("hand", "board", "temp")
                            for other in me.get(source) or []
                        ):
                            return label
                        if zone == "board":
                            row, col = card.get("row"), card.get("col")
                            if type(row) is int and type(col) is int:
                                return f"{label} ({row}, {col})"
                            return f"{label} #{uid}"
                        index = card.get("slot", pos) if "observation" not in view else pos
                        area = "手牌" if zone == "hand" else "临时区"
                        return f"{label}（{area}第 {index + 1} 格）"
                    if card and self._item_details.visible(card):
                        for item in card.get("items") or []:
                            if isinstance(item, dict) and item.get("uid") == uid:
                                return self._name(item)
            return "目标卡片"

        def slot(index, offer=False):
            if isinstance(shop, list):
                slots = me.get("offer") if offer else shop
                card = next((c for c in slots or [] if c["slot"] == index), None)
            else:
                page = (shop.get("offer") or {}) if offer else shop
                card = _at(page.get("slots"), index)
            number = index + 1
            return f"第 {number} 格" + (f" · {self._name(card)}" if card else "")

        if name == "pickBand":
            return f"{verb} · {self._bands.get(arg, {}).get('name') or arg}"
        if name in {"pickBondGroup", "pickCommand", "pickCard", "pickPersonalChoice"}:
            index = args[0] if name == "pickPersonalChoice" else args[-1]
            choices = view.get("choices") or self._choices(obs.get("choice") or {})
            return f"{verb} · " + (_at(choices, index) or f"第 {index + 1} 项")
        if name in {"buy", "pickReward"}:
            return f"{verb}{slot(arg, name == 'pickReward')}"
        if name == "freeze":
            frozen = shop.get("frozen") if isinstance(shop, dict) else me.get("shop_frozen")
            return "解锁商店" if frozen else verb
        if name == "useCommand":
            target = _at(args, 1) or {}
            label = f"{verb} · {self._effects.get(arg) or '当前指令'}"
            if "uid" in target:
                return f"{label} → {piece(target['uid'])}"
            if "slot" in target:
                return f"{label} → {slot(target['slot'])}"
            if "row" in target and "col" in target:
                return f"{label} → ({target['row']}, {target['col']})"
            return label
        if name in {"deploy", "move", "turn"}:
            _, row, col, direction = args
            facing = "向" + _DIRECTION.get(direction, "?")
            field = me.get("deployField", me.get("deploy_field"))
            if field == "bossR" and direction in ("LEFT", "RIGHT"):
                screen = "左" if direction == "RIGHT" else "右"
                facing = f"向{screen}（本席{facing}）"
            return f"{verb}{piece(arg)} · ({row}, {col}) {facing}"
        if name in {"withdraw", "sell", "destroy"}:
            return f"{verb}{piece(arg)}"
        if name == "equip":
            label = f"为{piece(args[1])}装备{piece(arg)}"
            if len(args) < 3 or type(args[2]) is not int:
                return label
            # A full inventory can expose multiple equip actions for the same source
            # and operator. Only resolve the outgoing instance on that operator.
            for zone in ("board", "hand", "temp"):
                for wearer in me.get(zone) or []:
                    if (
                        not wearer
                        or wearer.get("uid") != args[1]
                        or not self._item_details.visible(wearer)
                    ):
                        continue
                    if "item_uids" in wearer and "observation" not in view:
                        inventory = zip(wearer["item_uids"], wearer["item_details"], strict=True)
                    else:
                        inventory = (
                            (obj.get("uid") if isinstance(obj, dict) else None, detail)
                            for obj in wearer.get("items") or []
                            if (detail := self._item_details.project(obj)) is not None
                        )
                    for sequence, (uid, item) in enumerate(inventory, 1):
                        if uid != args[2]:
                            continue
                        form = {True: "精锐", False: "普通"}.get(item["golden"], "")
                        return f"{label} · 替换第 {sequence} 件 · {form}{item['name']}"
            return f"{label} · 替换装备（编号 {args[2]}）"
        if name == "reorder":
            return f"将{piece(arg)}放至手牌第 {args[1] + 1} 格"
        if name == "layout" and isinstance(arg, dict):
            return f"{verb} · {len(arg.get('pieces') or [])} 名干员"
        return verb

    def _terminal(self, report: dict, seat: int, old: dict) -> dict:
        player = next((p for p in report.get("players", []) if p.get("seat") == seat), {})
        stats = player.get("stats") or {}
        band = self._bands.get(player.get("bandId"), {})
        reason = report.get("reason")
        snapshot = {}
        if old:
            # The report does not carry a hand, shop, facing or skill configuration.
            # Never pass the report itself, the seed, player IDs or a hidden boss through.
            for key in (
                "funds",
                "pending_funds",
                "round_gained",
                "uses_left",
                "command_cost",
                "shop_level",
                "shop_frozen",
                "refresh_price",
                "free_refreshes",
                "upgrade_price",
                "deploy_cap",
                "command",
                "tiles",
                "shop",
                "hand",
                "temp",
                "last_battle",
                "board",
                "bonds",
            ):
                if key in old:
                    snapshot[key] = deepcopy(old[key])
            if report.get("modeId") in (None, old.get("mode")):
                for key in (
                    "disabled_bonds",
                    "disabled_bond_ids",
                    "mode_inactive_bond_ids",
                    "bond_restrictions_known",
                ):
                    if key in old:
                        snapshot[key] = deepcopy(old[key])
        if "lineup" in player:
            positioned = {(p["row"], p["col"], p["id"]): p for p in snapshot.get("board", [])}
            lineup = self._cards(player["lineup"])
            for unit in lineup:
                prev = positioned.get((unit["row"], unit["col"], unit["id"]))
                if prev:
                    if unit.get("base_range") and unit["base_range"] == prev.get("base_range"):
                        unit["skill_range"] = prev.get("skill_range")
                    for field in (
                        "uid",
                        "dir",
                        "skill",
                        "skill_name",
                        "module",
                        "module_id",
                        "bonds",
                        "bond_ids",
                    ):
                        if field in prev:
                            unit[field] = prev[field]
            snapshot["board"] = lineup
        if "bonds" in player:
            snapshot["bonds"] = [self._bond(b) for b in player["bonds"]]
        return {
            **snapshot,
            "snapshot_source": "last_decision" if old else "result",
            "opening": band.get("name", old.get("opening")),
            "initial_lp": band.get("totalHp", old.get("initial_lp")),
            "lp": player.get("lp", report.get("teamLp")),
            "result": {
                "victory": report.get("victory"),
                "reason": reason,
                "reason_label": {"defeat": "失败", "victory": "胜利", "eliminated": "提前淘汰"}.get(
                    reason, "已结算"
                ),
                "rounds_passed": report.get("roundsPassed"),
                "leaks": stats.get("leaks"),
                "kills": stats.get("kills"),
                "boss_damage": stats.get("bossDamage"),
                "perfect_rounds": stats.get("perfectRounds"),
                "activated_layers": stats.get("activatedLayers"),
            },
        }

    def project(
        self, view: dict, *, action: Action | None = None, previous: dict | None = None
    ) -> dict:
        """Return independent JSON data. A trace row's own action belongs to the next frame."""
        prior = previous or {}
        if "observation" in prior:
            prior = self.project(prior)
        done = bool(view.get("done") or view.get("type") == "terminal")
        report = view["result"] if done else {}
        obs = {} if done else view["observation"]
        me = obs.get("self") or {}
        seat = view.get("seat", me.get("seat", prior.get("seat", 0)))
        if prior.get("seat") != seat:
            prior = {}
        phase = "result" if done else view["phase"]
        mode = obs.get("modeId") or report.get("modeId")
        stage = obs.get("map") or report.get("stageId")
        previews = [
            e
            for e in obs.get("nextEnemies") or []
            if isinstance(e, dict)
            and not e.get("hidden")
            and not e.get("isHidden")
            and e.get("visible") is not False
            and e.get("tag") not in ("part", "hidden")
        ]
        field = me.get("deployField")
        if done:
            if stage == prior.get("map") and mode == prior.get("mode"):
                field = prior.get("deploy_field")
        elif "deployField" not in me and stage in self._single_fields:
            field = "normal"
        if field not in _FIELDS or stage not in self._maps:
            field = None
        spec = self._modes.get(mode, {})
        enemies = [self._enemy(e, field) for e in previews]
        disabled = _bond_ids(obs.get("disabledBonds"))
        boss = obs.get("boss") or report.get("bossId")
        band = self._bands.get(me.get("strategy"), {})
        command = me.get("command") or {}
        shop = me.get("shop") or {}
        last = obs.get("lastBattle")
        scene = {
            "round": view.get(
                "round", obs.get("round", prior.get("round", report.get("roundsPassed", 0)))
            ),
            "phase": phase,
            "phase_label": _PHASES.get(phase, "选择行动"),
            "done": done,
            "seat": seat,
            "snapshot_source": "observation",
            "mode": mode,
            "mode_name": spec.get("name", mode),
            "max_round": spec.get("lastRound"),
            "boss_round": spec.get("bossRound"),
            "map": stage,
            "map_name": self._maps.get(stage, stage),
            "boss": self.boss_name(boss),
            "opening": band.get("name"),
            "initial_lp": band.get("totalHp"),
            "command": self._effects.get(command.get("effectId")),
            "uses_left": command.get("usesLeft"),
            "command_cost": command.get("currentCost") if command.get("type") == "ACTIVE" else None,
            "lp": me.get("lp"),
            "funds": me.get("funds"),
            "pending_funds": me.get("pendingFunds"),
            "round_gained": me.get("roundGained"),
            "offer_source": (shop.get("offer") or {}).get("source"),
            "deploy_cap": me.get("deployCap"),
            "shop_level": shop.get("level"),
            "shop_frozen": shop.get("frozen"),
            "refresh_price": shop.get("refreshPrice"),
            "free_refreshes": shop.get("freeRefreshes"),
            "upgrade_price": shop.get("upgradePrice"),
            "shop": self._cards(shop.get("slots")),
            "offer": self._cards((shop.get("offer") or {}).get("slots")),
            "choices": self._choices(obs.get("choice") or {}),
            "hand": self._cards(me.get("hand")),
            "temp": self._cards(me.get("temp")),
            "board": self._cards(me.get("board")),
            "deploy_field": field,
            "terrain": [dict(t) for t in self._terrain.get((stage, field), self._unknown_terrain)],
            "boss_starts": _boss_starts(enemies),
            "tiles": [
                {key: tile.get(key) for key in ("row", "col", "position")}
                for tile in me.get("deployMap") or []
            ],
            "bonds": [self._bond(b) for b in me.get("bonds") or []],
            # disabledBonds is a union of mode exclusions and this run's pool
            # restrictions. A restricted secondary bond can still be active.
            "disabled_bonds": [self._bonds.get(b, b) for b in disabled or []],
            "disabled_bond_ids": disabled or [],
            "bond_restrictions_known": disabled is not None,
            "mode_inactive_bond_ids": _bond_ids(spec.get("inactiveBondIds")),
            "bond_choice_groups": _bond_groups(obs.get("choice") or {}),
            "enemies": enemies,
            "last_battle": {key: last.get(key) for key in ("round", "leaks", "perfect")}
            if last
            else None,
            "result": None,
            "action_label": self.action_label(action, previous),
        }
        if done:
            scene.update(self._terminal(report, seat, prior))
            if field is None:
                scene["tiles"] = []
        # Device state can be overridden mid-game. Public placement information takes precedence
        # over static map art. Do not infer which hidden device, if any, caused a change.
        positions = {(t["row"], t["col"]): t["position"] for t in scene["tiles"]}
        for tile in scene["terrain"]:
            if "device" in tile and scene["tiles"]:
                position = positions.get((tile["row"], tile["col"]))
                expected = {"platform": "ranged", "waterPlatform": "melee"}.get(tile["device"])
                if position != expected:
                    del tile["device"]
        scene["changes"] = _changes(prior, scene)
        return scene
