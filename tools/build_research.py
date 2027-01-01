"""Build opt-in hooks in an isolated checkout. No replacements in the upstream baseline."""

from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path

from bootstrap import (
    ROOT,
    SOURCE,
    build_binary,
    build_options,
    git_env,
    local_path,
    prepare_inputs,
    publish_verified,
    report,
    restore_engine,
    run_cli,
)
from members_native import SUPPORTS_MEMBERS
from members_native import integrate as integrate_members

WORK = ROOT / "build/research"
STAGE = WORK / "source"
TARGET = WORK / "cargo"


def put(dest: Path, contents: bytes) -> None:
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with dest.open("xb") as out:
            out.write(contents)
    elif dest.read_bytes() != contents:
        with tempfile.TemporaryDirectory(dir=dest.parent) as work:
            staged = Path(work) / dest.name
            staged.write_bytes(contents)
            staged.replace(dest)


def once(source: str, anchor: str, replacement: str) -> str:
    if source.count(anchor) != 1:
        raise RuntimeError(f"Unexpected upstream boundary: {anchor}")
    return source.replace(anchor, replacement, 1)


def integrate(path: str, data: bytes) -> bytes:
    data = integrate_members(path, data)
    if path == "crates/match/src/band_commands.rs":
        # A local opening is a separate draft choice. Its derived ability must never
        # add a second ticket to the ordinary command lottery of another opening.
        anchor = 'let mut cards: Vec<_> = entries(&self.gd.raw()["bands"])'
        return once(
            data.decode(),
            anchor,
            anchor + '\n            .filter(|(id, _)| !id.starts_with("band_custom_"))',
        ).encode()
    if path == "crates/match/src/lib.rs":
        return data + b"\npub mod research;\n"
    if path == "crates/session/src/main.rs":
        s = once(
            data.decode(),
            "enum Request {",
            """enum Request {
    WeishuSupports {},
    Research { entries: usize, capture: bool },
    Readback {},""",
        )
        a = "Request::Reset {"
        s = once(
            s,
            a,
            """Request::WeishuSupports {} => return Ok(serde_json::json!({"openings":1,"members":MEMBERS_VERSION})),
            Request::Research { entries, capture } =>
                return simcore_match::research::configure(entries, capture),
            Request::Readback {} => return Ok(simcore_match::research::readback()),
            """.replace("MEMBERS_VERSION", str(int(SUPPORTS_MEMBERS)))
            + a,
        )
        return s.encode()
    if path == "crates/match/src/flow/combat.rs":
        a = "let runner = crate::fields::FieldRunner::new"
        s = once(
            data.decode(),
            a,
            """let mut probe = crate::research::begin(
            &self.specs, self.game.state.round,
            self.game.state.is_solo && self.game.state.phase == Phase::Combat,
        );
        if let Some(results) = probe.as_mut().and_then(|p| p.lookup()) {
            self.submit_battles(&results, None)?;
            if let Some(p) = probe { p.finish(&results); }
            return Ok(results)
        }
        """
            + a,
        )
        end = "self.submit_battles(&results, resolution.as_ref())?;"
        s = once(s, end, end + "\n        if let Some(p) = probe { p.finish(&results); }")
        return s.encode()
    return data


def stage_source(*, offline: bool) -> None:
    local_path(STAGE)
    files = subprocess.check_output(["git", "-C", SOURCE, "ls-files", "-z"], env=git_env(offline))
    names = [s for s in files.decode("utf-8").split("\0") if s]
    plug = "crates/match/src/research.rs"
    allowed = set(names) | {plug}
    # Reject stale files and nested links before writing into the disposable tree.
    for p in STAGE.rglob("*"):
        if p.is_symlink() or p.is_junction():
            raise ValueError(f"拒绝在研究副本中使用链接 {p}")
        if p.is_file() and p.relative_to(STAGE).as_posix() not in allowed:
            raise RuntimeError(f"研究副本有额外文件，请先保留并核对 {p}")
    for name in names:
        source = SOURCE / name
        if source.is_symlink() or not source.is_file():
            raise ValueError(f"上游源码不是普通文件 {source}")
        put(STAGE / name, integrate(name, source.read_bytes()))
    put(STAGE / plug, (ROOT / "native/research.rs").read_bytes())


def main() -> None:
    args = build_options(__doc__, research=True)
    if args.restore is not None:
        report(restore_engine(args.restore, research=True, activate=args.activate))
        return
    env, versions = prepare_inputs(args.offline)
    env["CARGO_TARGET_DIR"] = str(local_path(TARGET))
    stage_source(offline=args.offline)
    exe = build_binary(STAGE, env, offline=args.offline)
    result = publish_verified(exe, research=True, activate=args.activate)
    report({**result, "toolchain": versions})


if __name__ == "__main__":
    run_cli(main)
