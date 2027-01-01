"""Read small views of a local, hash-pinned icon sheet. Never serve or retain the sheet."""

from __future__ import annotations

import json
import struct
import subprocess
import sys
from base64 import b64decode, b64encode
from pathlib import Path


def views(sheets: list[tuple[bytes, dict]]) -> dict[str, bytes]:
    """Keep Tk on its own main thread, with no visible windows or user paths in argv."""
    if not sheets or sys.platform != "win32":
        return {}
    payload = bytearray()
    keys = set()
    for image, slots in sheets:
        meta = json.dumps(slots).encode()
        payload.extend(struct.pack(">II", len(image), len(meta)))
        payload.extend(image)
        payload.extend(meta)
        keys.update(slots)
    try:
        display = subprocess.run(
            [sys.executable, "-I", "-S", "-B", str(Path(__file__).resolve())],
            input=payload,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            check=True,
            timeout=3,
        )
        result = json.loads(display.stdout)
        if isinstance(result, dict):
            return {
                key: b64decode(data, validate=True)
                for key, data in result.items()
                if key in keys and isinstance(data, str)
            }
    except (subprocess.SubprocessError, OSError, ValueError):
        # Minimal/headless Python distributions may have no Tk. Names remain readable.
        pass
    return {}


def _main() -> None:
    import tkinter

    window = tkinter.Tk()
    window.withdraw()
    stream = sys.stdin.buffer
    result = {}
    try:
        while header := stream.read(8):
            size, length = struct.unpack(">II", header)
            if not 0 < size <= 5 * 1024 * 1024 or not 0 < length <= 4096:
                return
            image = stream.read(size)
            slots = json.loads(stream.read(length))
            try:
                sheet = tkinter.PhotoImage(master=window, data=image, format="png")
                for key, (x, y, w, h) in slots.items():
                    data = window.tk.call(
                        str(sheet), "data", "-format", "png", "-from", x, y, x + w, y + h
                    )
                    result[key] = b64encode(data).decode("ascii")
                del sheet
            except tkinter.TclError:
                continue
        sys.stdout.write(json.dumps(result))
    finally:
        window.destroy()


if __name__ == "__main__":
    _main()
