"""Map selection and optional reference screenshots for new, local viewer games only."""

from __future__ import annotations

import struct
from collections.abc import Mapping
from hashlib import sha256
from pathlib import Path
from random import Random
from types import MappingProxyType

from .rules._bundle import read_json
from .scene import _terrain
from .session import Session
from .viewer_portraits import _directory, _read, _valid_png
from .viewer_rules import ViewerError

_NUMBERS = ("01", "02", "03", "04", "05", "06", "09", "10", "11", "12")
_IDS = {number: "act3autochess_m" + number for number in _NUMBERS}
_ROUTES = {f"/maps/{n}.png": n for n in _NUMBERS}
_MAX_RESETS = 512
_FILE_LIMIT = 6 * 1024 * 1024
_TOTAL_LIMIT = 32 * 1024 * 1024
# The calibrated normal-field camera varies even among equal-size references.
# A replacement file can be displayed, but must not silently reuse its projection.
_REFERENCE_SHA256 = {
    "01": "95d0ae38f60496a61396435e5cb26a94bdcdcc18df6f311b05f6bbefa118a394",
    "02": "be59f6459f758d6322189598d0c640852a91b3206c64a6d0e09486949d5d315f",
    "03": "1a357351bce7e9bd05eeafa00f67f615aac7a7e9dbf6f02328a4b2754c4650e7",
    "04": "3c010829fe78efed459a71d655c73daf9fb7dca7d29d5e74cd8b045f742b08ac",
    "05": "886a2c5c6b791139ed775f01392ff76923728d87605c9fc8dbc869a82f767baf",
    "06": "8e73d646cab66aafd456059db4ea7c018922f79171d5248a36a6383e357984af",
    "09": "57b3bb3ad7b8b83b8d2601ac90e695b9728bdb2dbaff368e4b4daa41a456eadd",
    "10": "6d12fb22ca2a11392a879ede5e74b5c06d50064edd7fad5ef2366d229686ae15",
    "11": "6538a943814f6c7f43e2455f9df352ef6f759f9f3890c84a29ec99e1f73d72d2",
    "12": "6073a2e7ad08268f176cf3d68db0d36aec285cc7854d77b1fca0f4eb9a26df14",
}
_EFFECT_PARAMS = {
    "infection": ("atk", "attack_speed", "damage", "duration"),
    "mire": ("intervalSec", "aspdPerStack", "moveMulPerStack", "maxStacks", "heavyWeight"),
    "speedup": ("attack_speed", "move_speed"),
}


def terrain_parameters(data_dir: Path, stage_id: str, visible: set[str]) -> dict:
    """Read only numeric public tile parameters from the run's pinned rules, once per game."""
    kinds = visible.intersection(_EFFECT_PARAMS)
    if not kinds or stage_id not in _IDS.values():
        return {}
    stage = read_json(data_dir / "season" / "stages.json").get(stage_id, {})
    special = stage.get("special")
    result = {}
    if not isinstance(special, dict):
        return result
    for kind in sorted(kinds):
        source = special.get(kind)
        if kind == "infection" and isinstance(source, dict):
            source = source.get("bb")
        names = _EFFECT_PARAMS[kind]
        if isinstance(source, dict) and all(
            type(source.get(k)) in (int, float) and abs(source[k]) <= 10**6 for k in names
        ):
            result[kind] = {k: source[k] for k in names}
    return result


def map_options(data_dir: Path, images: Mapping[str, bytes] | None = None) -> list[dict]:
    """Match the mode-specific roster and positive stage weights used by setup_match_waves."""
    season = data_dir / "season"
    modes = read_json(season / "config.json")["modes"]
    stages = read_json(season / "stages.json")
    result = []
    for number, key in _IDS.items():
        stage = stages.get(key)
        if not isinstance(stage, dict) or stage.get("id") != key or stage.get("active") is False:
            continue
        weight = stage.get("weight")
        if type(weight) not in (int, float) or weight <= 0:
            continue
        # "modes" within a stage is descriptive. The engine draws from the mode's own list.
        supported = [
            mode
            for mode, spec in modes.items()
            if spec.get("type") == "SINGLE"
            and isinstance(spec.get("stages"), list)
            and key in spec["stages"]
        ]
        if supported:
            row = {"id": key, "number": number, "name": stage["name"], "modes": supported}
            # Only public, fixed materials for the ordinary field, in screen order.
            visible = _terrain(stage, "normal")
            if all(t["kind"] != "unknown" for t in visible):
                cells = {(t["row"], t["col"]): t.get("device", t["kind"]) for t in visible}
                row["preview"] = [[cells[r, c] for c in range(11)] for r in range(12, 8, -1)]
                if (
                    images
                    and number in images
                    and sha256(images[number]).hexdigest() == _REFERENCE_SHA256.get(number)
                ):
                    row["referenceGrid"] = "wide" if number in ("01", "06", "12") else "close"
            result.append(row)
    return result


def validate_map(
    data_dir: Path, mode: str, map_id: str | None, map_pool: list[str] | None = None
) -> None:
    """Check a selection without starting a simulation or determining a future outcome."""
    if map_pool is not None:
        if map_id not in (None, ""):
            raise ViewerError("指定地图和地图池不能同时使用。")
        if (
            not isinstance(map_pool, list)
            or not 2 <= len(map_pool) <= len(_IDS)
            or not all(isinstance(key, str) and key in _IDS.values() for key in map_pool)
            or len(set(map_pool)) != len(map_pool)
        ):
            raise ViewerError("地图池应包含至少两张不同的可选地图。单张请使用指定地图。")
    elif map_id is None or map_id == "":
        return
    elif not isinstance(map_id, str) or map_id not in _IDS.values():
        raise ViewerError("请选择清单中的地图，或使用随机地图。")
    available = {row["id"] for row in map_options(data_dir) if mode in row["modes"]}
    if not available.issuperset(map_pool or [map_id]):
        raise ViewerError("当前难度无法选择其中的地图，请更换地图或难度。", 422)


def map_request(
    data_dir: Path, mode: str, seed: int, map_id: str | None, map_pool: list[str] | None
) -> dict | None:
    """Draw the target before any resets. First *eligible* resets would bias rare maps."""
    if type(seed) is not int or not 0 <= seed < 2**32:
        raise ViewerError("种子必须是 0 到 4294967295 之间的整数。")
    validate_map(data_dir, mode, map_id, map_pool)
    if map_pool is None:
        return {"id": map_id, "requestedSeed": seed} if map_id else None
    pool = sorted(map_pool)
    size = len(pool)
    # Fresh draws reject the incomplete final block in the browser. A manually
    # pinned word in that tail gets a deterministic index without changing the seed.
    index = seed % size if seed < 2**32 // size * size else Random(seed).randrange(size)
    return {
        "id": pool[index],
        "requestedSeed": seed,
        "method": "uniform-v1",
        "pool": pool,
    }


def select_map(
    sim: Session,
    mode: str,
    seed: int,
    map_id: str | None,
    map_pool: list[str] | None = None,
    *,
    players: list | None = None,
    team_share: float | None = None,
) -> dict | None:
    """Probe public reset results on an exclusive session, never an existing replay.

    A probe invalidates earlier session views. The caller resets once with the receipt's
    seed and the very same options to begin an ordinary, independently replayable game.
    """
    request = map_request(sim.data_dir, mode, seed, map_id, map_pool)
    if request is None:
        return None
    for offset in range(_MAX_RESETS):
        candidate = (seed + offset) % 2**32
        view = sim.reset(mode, candidate, players=players, team_share=team_share)
        actual = view["observation"].get("map")
        if actual == request["id"]:
            return request | {"seed": candidate}
        if not actual:
            raise ViewerError("当前规则的起始画面没有地图信息，无法指定地图。", 422)
    raise ViewerError("未在本次查找范围内匹配到地图，请换一个起始种子重试。", 422)


def select_map_seed(
    sim: Session,
    mode: str,
    seed: int,
    map_id: str | None,
    *,
    players: list | None = None,
    team_share: float | None = None,
) -> int:
    """Keep the original single-map entry point for offline probes."""
    if map_id in (None, ""):
        if type(seed) is not int or not 0 <= seed < 2**32:
            raise ViewerError("种子必须是 0 到 4294967295 之间的整数。")
        return seed
    selection = select_map(sim, mode, seed, map_id, players=players, team_share=team_share)
    return selection["seed"] if selection else seed


def matches_selection(data_dir: Path, mode: str, seed: int, actual: str, selection: dict) -> bool:
    """Verify recorded draw and public start without disturbing a replay session."""
    if (
        not isinstance(selection, dict)
        or type(selection.get("seed")) is not int
        or selection["seed"] != seed
        or selection.get("id") != actual
    ):
        return False
    try:
        origin = map_request(
            data_dir,
            mode,
            selection.get("requestedSeed"),
            None if "pool" in selection else actual,
            selection.get("pool"),
        )
    except ViewerError:
        return False
    return (
        origin is not None
        and selection == (origin | {"seed": seed})
        and (seed - origin["requestedSeed"]) % 2**32 < _MAX_RESETS
    )


def map_key(path: str) -> str | None:
    """The HTTP request selects a fixed image key. It can never supply a file path."""
    return _ROUTES.get(path) if isinstance(path, str) else None


def _reference_root(root: Path) -> Path | None:
    try:
        text = _read(root / "root.txt", 4096).decode("utf-8-sig").strip()
    except UnicodeDecodeError:
        return None
    if not text or not text.isprintable():
        return None
    folder = Path(text)
    return folder if _directory(folder) else None


def _screenshot(data: bytes) -> bool:
    """Serve intact RGB or RGBA PNGs only. Refuse comments, profiles and EXIF."""
    if not _valid_png(data, 2560) or data[25] not in (2, 6):
        return False
    offset = 8
    while offset < len(data):
        size, kind = struct.unpack_from(">I4s", data, offset)
        if kind not in (b"IHDR", b"IDAT", b"IEND"):
            expected = {
                b"sRGB": 1,
                b"sBIT": 3 if data[25] == 2 else 4,
                b"gAMA": 4,
                b"cHRM": 32,
                b"pHYs": 9,
            }
            if expected.get(kind) != size:
                return False
        offset += size + 12
    return True


def build_maps(root: Path) -> MappingProxyType[str, bytes]:
    """Freeze only numbered normal-field references explicitly configured on this machine."""
    images: dict[str, bytes] = {}
    if not _directory(root):
        return MappingProxyType(images)
    references = _reference_root(root)
    arklab = references / "arklab" if references else None
    if arklab and not _directory(arklab):
        arklab = None
    budget = _TOTAL_LIMIT
    for number, key in _IDS.items():
        if budget <= 0:
            break
        limit = min(_FILE_LIMIT, budget)
        data = _read(root / f"{number}.png", limit)
        if not data and references:
            if number == "01":
                data = _read(references / "shop-test.png", limit)
            elif arklab:
                data = _read(arklab / f"{key}.png", limit)
        if _screenshot(data):
            images[number] = data
            budget -= len(data)
    return MappingProxyType(images)
