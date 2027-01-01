"""Read-only local PNGs for the offline viewer. No scanning, writes or network lookups."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import struct
import zlib
from collections import Counter
from pathlib import Path, PureWindowsPath
from types import MappingProxyType
from unicodedata import normalize

_PROJECT = Path(__file__).parents[2]
_FILE_LIMIT = 1024 * 1024
_TOTAL_LIMIT = 32 * _FILE_LIMIT
_SIDE_LIMIT = 512
_PNG = b"\x89PNG\r\n\x1a\n"
_BAND = re.compile(r"band_(?!custom_)[a-z0-9_]{1,64}")
_OPERATOR = re.compile(r"chess_char_[a-z0-9_]{1,64}_a")
_BOND = re.compile(r"bond_(?!custom_)[a-zA-Z0-9_]{1,64}")
_CHARACTER = re.compile(r"char_[a-z0-9_]{1,64}")
_ROLE = re.compile(r"role_(?:MEDIC|SUPPORT|SPECIAL|TANK|WARRIOR|PIONEER|SNIPER|CASTER)")
_EQUIPMENT = re.compile(r"chess_item_[0-9]_[0-9]{2}_e_a")
_NAME = re.compile(r"[a-zA-Z0-9\u3400-\u9fff][a-zA-Z0-9\u3400-\u9fff._·-]{0,63}")


def portrait_key(path: str) -> str | None:
    """An HTTP path can only select an existing key, never become a file name."""
    if not path.startswith("/portraits/") or not path.endswith(".png"):
        return None
    key = path[len("/portraits/") : -4]
    return (
        key if any(p.fullmatch(key) for p in (_BAND, _OPERATOR, _BOND, _ROLE, _EQUIPMENT)) else None
    )


def _linked(info: os.stat_result) -> bool:
    return stat.S_ISLNK(info.st_mode) or bool(
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def _directory(folder: Path) -> bool:
    if not folder.is_absolute() or ".." in folder.parts or folder.anchor.startswith(("//", "\\\\")):
        return False
    if os.name == "nt":
        # Exclude device namespaces, alternate streams and mapped network drives.
        from ctypes import windll

        if not re.fullmatch("[a-zA-Z]:", folder.drive) or any(
            ":" in part or part.endswith((" ", ".")) for part in folder.parts[1:]
        ):
            return False
        if windll.kernel32.GetDriveTypeW(folder.anchor) not in (2, 3, 6):
            return False
    try:
        for parent in (*reversed(folder.parents), folder):
            info = parent.lstat()
            if _linked(info) or not stat.S_ISDIR(info.st_mode):
                return False
    except (OSError, ValueError):
        return False
    return True


def _read(path: Path, limit: int) -> bytes:
    """Use only ordinary single-link files, bounded even if replaced during a read."""
    try:
        info = path.lstat()
        if (
            _linked(info)
            or not stat.S_ISREG(info.st_mode)
            or info.st_nlink != 1
            or not 0 < info.st_size <= limit
        ):
            return b""
        with path.open("rb") as stream:
            if not os.path.samestat(info, os.fstat(stream.fileno())):
                return b""
            data = stream.read(limit + 1)
        return data if len(data) == info.st_size else b""
    except (OSError, ValueError):
        return b""


def _roots():
    local = _PROJECT / "config" / "user.icons"
    present = _directory(local)
    if present:
        yield local
    external = os.environ.get("WEISHU_ICON_ROOT")
    if external is None and present:
        try:
            external = _read(local / "root.txt", 4096).decode("utf-8-sig").strip()
        except UnicodeDecodeError:
            return
    if external and len(external) <= 4096 and not any(ord(c) < 32 for c in external):
        folder = Path(external)
        if folder != local and _directory(folder):
            yield folder


def _valid_png(data: bytes, side: int = _SIDE_LIMIT) -> bool:
    """Static, non-interlaced icons. Check CRCs and bounded scanlines, not just a signature."""
    if not data.startswith(_PNG) or len(data) < 45 or data[8:16] != b"\x00\x00\x00\rIHDR":
        return False
    width, height, depth, color, codec, filt, interlace = struct.unpack_from(">IIBBBBB", data, 16)
    channels = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(color)
    if (
        not (0 < width <= side and 0 < height <= side)
        or not channels
        or depth not in ((1, 2, 4, 8) if color in (0, 3) else (8,))
        or codec
        or filt
        or interlace
    ):
        return False
    stride = 1 + (width * depth * channels + 7) // 8
    pos = len(_PNG)
    compressed = bytearray()
    palette = ended = False
    while pos + 12 <= len(data):
        size, kind = struct.unpack_from(">I4s", data, pos)
        end = pos + 8 + size
        if end + 4 > len(data) or not kind.isalpha() or not kind[2:3].isupper():
            return False
        if zlib.crc32(data[pos + 4 : end]) != struct.unpack_from(">I", data, end)[0]:
            return False
        if kind == b"IEND":
            if size or end + 4 != len(data) or not compressed:
                return False
            try:
                decoder = zlib.decompressobj()
                pixels = decoder.decompress(compressed, stride * height + 1)
            except zlib.error:
                return False
            return (
                decoder.eof
                and not decoder.unused_data
                and len(pixels) == stride * height
                and max(pixels[::stride]) <= 4
            )
        if kind == b"IDAT":
            if ended or (color == 3 and not palette):
                return False
            compressed.extend(data[pos + 8 : end])
        elif kind == b"PLTE":
            if palette or compressed or color in (0, 4) or not 0 < size <= 768 or size % 3:
                return False
            palette = True
        elif pos != len(_PNG):
            if kind[:1].isupper() or kind in (b"acTL", b"fcTL", b"fdAT"):
                return False
            ended = bool(compressed)
        pos = end + 4
    return False


def _candidates(options: dict):
    """Discard custom rows and all ambiguous IDs before matching individual PNGs."""
    bands, operators = [], []
    for group, pattern, output in (("bands", _BAND, bands), ("operators", _OPERATOR, operators)):
        for row in options.get(group, ()):
            if not isinstance(row, dict) or row.get("custom") or row.get("weishuCustom"):
                continue
            key = row.get("id")
            if isinstance(key, str) and pattern.fullmatch(key):
                output.append(row)
    ids = Counter(row["id"] for row in bands + operators)
    for row in bands:
        key = row["id"]
        if ids[key] == 1:
            yield key, [("strategies", key)]

    bonds = [row for row in options.get("bonds", ()) if isinstance(row, dict)]
    labels = Counter(row.get("name") for row in bonds if isinstance(row.get("name"), str))
    for row in bonds:
        key, name = "bond_" + str(row.get("id", "")), row.get("name")
        if (
            _BOND.fullmatch(key)
            and isinstance(name, str)
            and labels[name] == 1
            and _NAME.fullmatch(name)
            and ".." not in name
            and not name.endswith(".")
            and not PureWindowsPath(name).is_reserved()
        ):
            yield key, [("covenants", name)]

    equipment = [r for r in options.get("equipment", ()) if isinstance(r, dict)]
    labels = Counter(r.get("name") for r in equipment if isinstance(r.get("name"), str))
    for row in equipment:
        key, name = row.get("id"), row.get("name")
        if (
            isinstance(key, str)
            and _EQUIPMENT.fullmatch(key)
            and row.get("baseId") == key
            and isinstance(name, str)
            and labels[name] == 1
            and _NAME.fullmatch(name)
            and ".." not in name
            and not name.endswith(".")
            and not PureWindowsPath(name).is_reserved()
        ):
            yield key, [("equipment", name)]

    # A repeated display name cannot identify the operator. A unique character ID still can.
    counts = {
        field: Counter(
            normalize("NFKC", row[field]).casefold()
            for row in operators
            if isinstance(row.get(field), str)
        )
        for field in ("name", "iconId")
    }
    for row in operators:
        if ids[row["id"]] != 1:
            continue
        choices = []
        for field, pattern, folder in (
            ("name", _NAME, "operators"),
            ("iconId", _CHARACTER, "skin_avatars"),
        ):
            stem = row.get(field)
            if not isinstance(stem, str) or not pattern.fullmatch(stem):
                continue
            if ".." in stem or stem.endswith(".") or PureWindowsPath(stem).is_reserved():
                continue
            normalized = normalize("NFKC", stem).casefold()
            if counts[field][normalized] == 1:
                choices.append((folder, stem))
        if choices:
            yield row["id"], choices


def _role_views(root: Path, needed: set[str]) -> dict[str, bytes]:
    """An opt-in user file can point at specific regions. No paths are accepted over HTTP."""
    if not needed or not _directory(root):
        return {}
    source = root / "roles.json"
    if not source.is_file():
        return {}
    try:
        groups = json.loads(_read(source, 16384).decode("utf-8-sig"))
    except (ValueError, RecursionError):
        return {}
    if not isinstance(groups, list) or not 1 <= len(groups) <= 8:
        return {}
    from .viewer_sheets import views

    sheets = []
    budget = 16 * 1024 * 1024
    missing = set(needed)
    for record in groups:
        if not isinstance(record, dict) or not isinstance(record.get("slots"), dict):
            continue
        slots = {
            "role_" + name: rect
            for name, rect in record["slots"].items()
            if "role_" + name in missing
            and isinstance(rect, list)
            and len(rect) == 4
            and all(type(n) is int and n >= 0 for n in rect)
            and 1 <= rect[2] <= 64
            and 1 <= rect[3] <= 64
        }
        location = record.get("source")
        digest = record.get("sha256")
        if not slots or not isinstance(location, str) or not isinstance(digest, str):
            continue
        path = Path(location)
        if not re.fullmatch(r"[a-zA-Z0-9_\-]{1,120}\.png", path.name) or not _directory(
            path.parent
        ):
            continue
        data = _read(path, min(budget, 5 * 1024 * 1024))
        budget -= len(data)
        if (
            not data
            or hashlib.sha256(data).hexdigest() != digest.lower()
            or not _valid_png(data, 2560)
        ):
            continue
        width, height = struct.unpack_from(">II", data, 16)
        if not all(x + w <= width and y + h <= height for x, y, w, h in slots.values()):
            continue
        sheets.append((data, slots))
        missing.difference_update(slots)
    return views(sheets)


def build_index(options: dict) -> MappingProxyType[str, bytes]:
    """Freeze validated bytes per server so subsequent requests never reopen paths."""
    roots = tuple(_roots())
    folders = {
        (root, name): root / name
        for root in roots
        for name in (
            "operators",
            "skin_avatars",
            "strategies",
            "covenants",
            "professions",
            "equipment",
        )
        if _directory(root / name)
    }
    if not roots:
        return MappingProxyType({})
    from .scene import PROFESSIONS

    labels = {
        r["profession"]
        for r in options.get("operators", ())
        if isinstance(r, dict) and isinstance(r.get("profession"), str)
    }
    roles = {"role_" + code for code, label in PROFESSIONS.items() if label in labels}
    candidates = list(_candidates(options))
    candidates += [(key, [("professions", key[5:])]) for key in sorted(roles)]
    images = {}
    remaining = _TOTAL_LIMIT
    for key, choices in candidates:
        for root in roots:
            for name, stem in choices:
                folder = folders.get((root, name))
                if folder is None:
                    continue
                data = _read(folder / (stem + ".png"), min(_FILE_LIMIT, remaining))
                if _valid_png(data):
                    images[key] = data
                    remaining -= len(data)
                    break
            if key in images:
                break
    views = _role_views(_PROJECT / "config" / "user.icons", roles - images.keys())
    for key, data in views.items():
        if key in roles and key not in images and len(data) <= remaining and _valid_png(data, 64):
            images[key] = data
            remaining -= len(data)
    return MappingProxyType(images)
