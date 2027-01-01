"""Data-only NPZ import for a bounded local candidate scorer.

No pickle, header evaluation, filesystem extraction or archive-supplied code.
Only the small opaque reference is sent again for each trial.
"""

from __future__ import annotations

import hashlib
import io
import re
import secrets
import struct
import threading
import zipfile
from collections import OrderedDict
from time import monotonic

import numpy as np

from .viewer_adapter import FORMAT
from .viewer_rules import ViewerError
from .viewer_trial import WIDTH

MAX_WEIGHTS = 32 * 1024 * 1024
_TTL = 1800
# The canonical header emitted by numpy.savez for a C-order float32 vector/matrix.
_HEADER = re.compile(
    rb"\{'descr': '<f4', 'fortran_order': False, 'shape': "
    rb"\(([1-9][0-9]{0,3}),(?: ([1-9][0-9]{0,3}))?\), \} *\n"
)


def _require(ok, message="请使用手册中的 NPZ 评分器格式，或通过本机 Agent 接入。"):
    if not ok:
        raise ViewerError(message, 422)


def _array(data: bytes):
    _require(data.startswith(b"\x93NUMPY\x01\x00") and len(data) >= 10)
    offset = 10 + int.from_bytes(data[8:10], "little")
    _require(11 <= offset <= min(512, len(data)))
    parsed = _HEADER.fullmatch(data[10:offset])
    _require(parsed, "权重需为连续存储的小端 float32 数组，不接受对象和其他类型。")
    shape = tuple(int(v) for v in parsed.groups() if v)
    _require(max(shape) <= 2048, "评分器每层最多 2048 个单元。")
    size = shape[0] * (shape[1] if len(shape) > 1 else 1)
    _require(len(data) == offset + 4 * size)
    values = np.frombuffer(data, dtype="<f4", offset=offset).reshape(shape)
    _require(np.max(np.abs(values)) <= 10000, "权重或偏置超出范围，或包含无效数值。")
    return values


def parse_weights(raw: bytes):
    """Strict, uncompressed numpy.savez subset. Reject large central directories up front."""
    _require(22 <= len(raw) <= MAX_WEIGHTS)
    sig, disk, first, local, count, size, offset, comment = struct.unpack("<4s4H2IH", raw[-22:])
    _require(
        sig == b"PK\x05\x06"
        and disk == first == comment == 0
        and local == count
        and count in (2, 4, 6, 8, 10, 12)
        and 0 < size <= 4096
        and offset + size + 22 == len(raw)
        and raw[offset - 20 : offset - 16] != b"PK\x06\x07"
    )
    try:
        with zipfile.ZipFile(io.BytesIO(raw)) as archive:
            files = archive.infolist()
            keys = {f"{k}{i}.npy" for i in range(1, count // 2 + 1) for k in ("w", "b")}
            _require(
                len(files) == count
                and {f.orig_filename for f in files} == keys
                and sum(f.file_size for f in files) <= len(raw)
            )
            _require(
                all(
                    f.compress_type == zipfile.ZIP_STORED
                    and f.flag_bits == 0
                    and f.file_size == f.compress_size
                    and 0 < f.file_size <= MAX_WEIGHTS
                    for f in files
                ),
                "请使用 numpy.savez 保存未压缩的数值权重。",
            )
            layers = []
            width = WIDTH
            for i in range(1, count // 2 + 1):
                w = _array(archive.read(f"w{i}.npy"))
                b = _array(archive.read(f"b{i}.npy"))
                _require(
                    w.ndim == 2 and w.shape[1] == width and b.shape == (w.shape[0],),
                    f"请核对第 {i} 层。权重应有 {width} 列，偏置个数应与行数相同。",
                )
                layers.append((w, b))
                width = len(b)
            _require(width == 1, "最后一层须为每个候选输出一个分数。")
            return tuple(layers)
    except ViewerError:
        raise
    except (
        ValueError,
        RuntimeError,
        zipfile.BadZipFile,
        EOFError,
        OSError,
        KeyError,
        IndexError,
        OverflowError,
        struct.error,
    ) as exc:
        raise ViewerError("NPZ 文件受损或格式不支持，请重新导出。", 422) from exc


class WeightStore:
    """Keep at most two private imports per viewer. Active trials hold their own references."""

    def __init__(self):
        self._items = OrderedDict()
        self._lock = threading.Lock()
        self.upload = threading.Lock()

    def _expire(self):
        for token in list(self._items):
            if self._items[token][0] < monotonic():
                del self._items[token]

    def add(self, raw: bytes):
        layers = parse_weights(raw)
        digest = hashlib.sha256(raw).hexdigest()
        token = secrets.token_hex(16)
        spec = {
            "format": FORMAT,
            "name": "NPZ 评分器 · " + digest[:10],
            "kind": "dense",
            "control": "all",
            "weights": token,
        }
        with self._lock:
            self._expire()
            self._items[token] = (monotonic() + _TTL, spec.copy(), layers)
            if len(self._items) > 2:
                self._items.popitem(last=False)
        return {
            "agent": spec,
            "parameters": sum(w.size + b.size for w, b in layers),
            "layers": [WIDTH, *(len(b) for _, b in layers)],
            "sha256": digest,
        }

    def get(self, spec):
        token = spec.get("weights")
        with self._lock:
            self._expire()
            item = self._items.get(token) if isinstance(token, str) else None
            if item is None or spec != item[1]:
                raise ViewerError("这份权重已过期或被替换，请重新选择文件。", 422)
            self._items.move_to_end(token)
            self._items[token] = (monotonic() + _TTL, item[1], item[2])
            return item[2]
