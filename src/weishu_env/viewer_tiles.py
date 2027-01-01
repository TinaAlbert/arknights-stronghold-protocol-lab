"""Read-only, optional terrain textures for the local replay viewer."""

from __future__ import annotations

import struct
from pathlib import Path
from types import MappingProxyType

from .viewer_portraits import _directory, _read, _valid_png

_KINDS = (
    "path",
    "floor",
    "high",
    "blocked",
    "ground",
    "infection",
    "mire",
    "grass",
    "speedup",
    "crate",
    "platform",
    "mound",
    "waterPlatform",
    "spawn",
    "goal",
    "portal",
    "portal_in",
    "boss",
)
_MAPS = ("01", "02", "03", "04", "05", "06", "09", "10", "11", "12")
_KEYS = _KINDS + tuple(f"{number}.{kind}" for number in _MAPS for kind in _KINDS)
_ROUTES = {f"/tiles/{key}.png": key for key in _KEYS}
_FILE_LIMIT = 1024 * 1024
_TOTAL_LIMIT = 16 * _FILE_LIMIT
_SIDE_LIMIT = 512


def tile_key(path: str) -> str | None:
    """Only a literal, unescaped route can select an existing index key."""
    return _ROUTES.get(path) if isinstance(path, str) else None


def _public_png(data: bytes) -> bytes:
    """Keep pixel and transparency chunks. Omit comments, EXIF and embedded profiles."""
    if not _valid_png(data, _SIDE_LIMIT):
        return b""
    # The common validator has already checked structure, chunk CRCs and scanlines.
    color = data[25]
    out = bytearray(data[:8])
    pos = 8
    palette = 0
    transparent = pixels = False
    while pos < len(data):
        size, kind = struct.unpack_from(">I4s", data, pos)
        end = pos + 12 + size
        if kind == b"PLTE":
            palette = size // 3
            if color == 3 and palette > 1 << data[24]:
                return b""
        elif kind == b"tRNS":
            if transparent or pixels:
                return b""
            if not (
                (color == 3 and 0 < size <= palette)
                or (color == 0 and size == 2)
                or (color == 2 and size == 6)
            ):
                return b""
            transparent = True
        elif kind == b"IDAT":
            pixels = True
        if kind in (b"IHDR", b"IDAT", b"IEND", b"tRNS") or (kind == b"PLTE" and color == 3):
            out.extend(data[pos:end])
        pos = end
    return bytes(out)


def build_tiles(root: Path) -> MappingProxyType[str, bytes]:
    """Freeze a server-specified local directory without scanning it or following links."""
    images: dict[str, bytes] = {}
    if _directory(root):
        remaining = _TOTAL_LIMIT
        for key in _KEYS:
            if remaining <= 0:
                break
            data = _read(root / (key + ".png"), min(_FILE_LIMIT, remaining))
            if image := _public_png(data):
                images[key] = image
                remaining -= len(data)
    return MappingProxyType(images)
