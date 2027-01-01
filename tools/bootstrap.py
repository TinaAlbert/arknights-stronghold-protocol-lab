"""Fetch a fixed research core, install verified JSON tables, build in the project.

Run with uv run --frozen python tools/bootstrap.py [--offline] [--test-upstream].
Use --restore <sha256> --activate to restore a single archived base engine.
Never update an existing checkout or ruleset implicitly.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import tarfile
import tempfile
from pathlib import Path
from urllib.request import Request, urlopen

from weishu_env.rules import rules_digest

ROOT = Path(__file__).resolve().parents[1]
LOCK = json.loads((ROOT / "config/engine.lock.json").read_text("utf-8"))
REFERENCES = ROOT / "references"
SOURCE = REFERENCES / "stronghold"
BASE = ROOT / "data/base"
TARGET = ROOT / "build/cargo"
BINARY = TARGET / "release" / ("simcore.exe" if os.name == "nt" else "simcore")
ACTIVE = ROOT / "build/runtime" / BINARY.name
RESEARCH_ACTIVE = ROOT / "build/research/runtime" / BINARY.name


def sha(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def local_path(path: Path) -> Path:
    """Build products and caches must stay under the project, even on Windows."""
    relative = path.relative_to(ROOT)
    p = ROOT
    for part in relative.parts:
        p /= part
        if part == ".." or p.is_symlink() or p.is_junction():
            raise ValueError(f"拒绝写入链接或越界路径 {p}")
    return path


def archive_engine(binary: Path, *, expected: str | None = None) -> Path:
    """Keep immutable copies for strict replay, independent of the current runtime."""
    digest = sha(binary)
    if expected is not None and digest != expected:
        raise RuntimeError("构建产物在自检过程中发生变化，未切换运行版本")
    history = local_path(ROOT / "build/engines" / digest / binary.name)
    history.parent.mkdir(parents=True, exist_ok=True)
    if not history.exists():
        with tempfile.TemporaryDirectory(dir=history.parent) as work:
            staged = Path(work) / binary.name
            shutil.copy2(binary, staged)
            if sha(staged) != digest:
                raise RuntimeError("归档复制校验失败，未切换运行版本")
            staged.rename(history)
    if sha(history) != digest:
        raise ValueError(f"归档文件摘要异常，请保留现场并核查来源 {history}")
    return history


def publish(
    binary: Path, *, activate: bool = False, active: Path | None = None, expected: str | None = None
) -> str:
    """Pin training binaries outside of Cargo's replaceable output directory."""
    history = archive_engine(binary, expected=expected)
    digest = history.parent.name
    active = local_path(active or ACTIVE)
    active.parent.mkdir(parents=True, exist_ok=True)
    if active.exists():
        previous = sha(active)
        old = local_path(ROOT / "build/engines" / previous / binary.name)
        if not old.is_file() or sha(old) != previous:
            raise RuntimeError("当前引擎与已归档文件不符，请先核实其来源")
        if previous == digest or not activate:
            return previous
    with tempfile.TemporaryDirectory(dir=active.parent) as work:
        staged = Path(work) / binary.name
        shutil.copy2(history, staged)
        if sha(staged) != digest:
            raise RuntimeError("归档在复制时变更，未切换运行版本")
        staged.replace(active)
    return digest


def probe_engine(binary: Path, *, research: bool) -> None:
    """Exercise the executable on the pinned season. Also reject crossed restores."""
    commands = [
        b'{"op":"weishusupports"}',
        b'{"op":"research","entries":1,"capture":false}',
        b'{"op":"readback"}',
        b'{"op":"reset","mode":"mode_single_1","seed":1}',
    ]
    result = subprocess.run(
        [str(binary), "match", "--data", str(BASE)],
        input=b"\n".join(commands) + b"\n",
        stdout=subprocess.PIPE,
        check=True,
        timeout=60,
    )
    rows = [json.loads(line) for line in result.stdout.splitlines()]
    if len(rows) != len(commands) or any(not isinstance(row, dict) for row in rows):
        raise RuntimeError(f"引擎自检未收到完整回执 {binary}")
    support, config, state, first = rows
    if research:
        if (
            any("error" in row for row in rows)
            or any(
                type(support.get(k)) is not int or support[k] != 1 for k in ("members", "openings")
            )
            or config != {"research": 1, "entries": 1, "capture": False}
            or state.get("enabled") is not True
            or state.get("research") != 1
            or state.get("capacity") != 1
        ):
            raise RuntimeError("研究引擎未通过自定义开局、成员或战斗接口自检")
    else:
        for row, key in zip(rows, ("weishusupports", "research", "readback")):
            if not str(row.get("error", "")).startswith(f"unknown variant `{key}`"):
                raise RuntimeError("普通引擎检测到不匹配的扩展接口，请核对归档类型")
    if (
        "error" in first
        or first.get("done") is not False
        or first.get("session") != 0
        or not isinstance(first.get("legal"), list)
        or not first["legal"]
        or not isinstance(first.get("observation"), dict)
    ):
        raise RuntimeError("引擎未返回可用开局，保留原运行版本")


def publish_verified(
    binary: Path, *, research: bool, activate: bool, restore: str | None = None
) -> dict:
    """Only publish the exact bytes that passed the reset and capability probes."""
    active = RESEARCH_ACTIVE if research else ACTIVE
    candidate = sha(binary)
    if restore is not None and candidate != restore:
        raise ValueError(f"待恢复的引擎归档摘要不匹配 {binary}")
    probe_engine(binary, research=research)
    chosen = publish(binary, active=active, activate=activate, expected=candidate)
    return {
        "kind": "research" if research else "base",
        "commit": LOCK["commit"] if restore is None else None,
        "built_sha256": candidate if restore is None else None,
        "restored_sha256": restore,
        "active_sha256": chosen,
        "engine_sha256": chosen,
        "runtime": str(active),
        "rules_sha256": LOCK["rules_sha256"],
    }


def restore_engine(digest: str, *, research: bool, activate: bool) -> dict:
    """Restore only a complete SHA-256 and the correct engine family. No recompilation."""
    if not activate or not re.fullmatch(r"[0-9a-fA-F]{64}", digest):
        raise ValueError("恢复须同时指定 --activate 和完整的归档 SHA-256")
    digest = digest.lower()
    history = local_path(ROOT / "build/engines" / digest / BINARY.name)
    if not history.is_file():
        raise FileNotFoundError(f"找不到指定的引擎归档 {history}")
    check_pack(local_path(BASE))
    return publish_verified(history, research=research, activate=True, restore=digest)


def check_pack(path: Path) -> None:
    if rules_digest(path) != LOCK["rules_sha256"]:
        raise ValueError(f"{path} 的内容与锁定的赛季不同。请单独保存改动并使用增量规则。")


def install_tables(archive: Path, dest: Path, *, offline: bool) -> None:
    if dest.exists():
        check_pack(dest)
        return
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not archive.exists():
        if offline:
            raise FileNotFoundError(
                f"离线恢复缺少数据包 {archive}，请先联网准备一次或放入校验后的原包"
            )
        with tempfile.TemporaryDirectory(dir=archive.parent) as work:
            staged = Path(work) / "package.tar.gz"
            request = Request(LOCK["archive"], headers={"User-Agent": "weishu-env-bootstrap"})
            with urlopen(request, timeout=90) as response, staged.open("xb") as f:
                if not response.geturl().startswith("https://"):
                    raise ValueError("Rule archive requires HTTPS")
                shutil.copyfileobj(response, f)
            if sha(staged) != LOCK["archive_sha256"]:
                raise ValueError("Unexpected r6 package digest")
            staged.rename(archive)
    if sha(archive) != LOCK["archive_sha256"]:
        raise ValueError(f"Unexpected package digest: {archive}")
    required = {"data/battle.json"} | {f"data/season/{k}.json" for k in LOCK["tables"]}
    with tempfile.TemporaryDirectory(dir=dest.parent) as work, tarfile.open(archive, "r:gz") as tf:
        staged = Path(work) / "base"
        (staged / "season").mkdir(parents=True)
        for member in tf:
            if member.isdir() and member.name in {"data", "data/season"}:
                continue
            if not member.isfile() or member.name not in required or member.size > 100 * 1024**2:
                raise ValueError(f"Unknown or duplicate table: {member.name}")
            required.remove(member.name)
            with tf.extractfile(member) as src, (staged / member.name[5:]).open("xb") as out:
                shutil.copyfileobj(src, out)
        if required:
            raise ValueError(f"Incomplete pack: {sorted(required)}")
        check_pack(staged)
        staged.rename(dest)


def git_env(offline: bool) -> dict[str, str]:
    env = os.environ.copy()
    for name in (
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
        "GIT_OBJECT_DIRECTORY",
    ):
        env.pop(name, None)
    env["GIT_TERMINAL_PROMPT"] = "0"
    if offline:
        env["GIT_NO_LAZY_FETCH"] = "1"
    return env


def prepare_source(offline: bool) -> None:
    local_path(SOURCE)
    REFERENCES.mkdir(parents=True, exist_ok=True)
    env = git_env(offline)
    if not SOURCE.is_dir():
        if offline:
            raise FileNotFoundError(f"离线构建缺少带 .git 的上游检出 {SOURCE}")
        with tempfile.TemporaryDirectory(dir=REFERENCES) as work:
            stage = Path(work) / "stronghold"
            git = ["git", "-C", str(stage), "-c", "credential.interactive=false"]
            for command in (
                ["git", "init", "-q", str(stage)],
                [*git, "remote", "add", "origin", LOCK["repository"]],
                [*git, "fetch", "--depth", "1", "--no-tags", "origin", LOCK["commit"]],
                [*git, "checkout", "-q", "--detach", LOCK["commit"]],
            ):
                subprocess.run(command, check=True, env=env)
            stage.rename(SOURCE)
    if not local_path(SOURCE / ".git").exists():
        raise ValueError(f"需要独立的干净 Git 检出，请核对 {SOURCE}")
    git = ["git", "-C", str(SOURCE)]
    head = subprocess.check_output([*git, "rev-parse", "HEAD"], text=True, env=env).strip()
    dirty = subprocess.check_output(
        [*git, "status", "--porcelain", "--untracked-files=all"], env=env
    )
    if dirty or head != LOCK["commit"] or sha(SOURCE / "Cargo.lock") != LOCK["cargo_lock_sha256"]:
        raise ValueError("上游基线有修改或版本不符。请保留改动，使用独立的干净检出。")


def build_env(*, offline: bool = False) -> dict[str, str]:
    """Respect the configured Rust installation. Only adjust the child process."""
    env = os.environ.copy()
    path = env.get("PATH", "")
    if not shutil.which("cargo", path=path):
        home = Path(env["CARGO_HOME"]) if env.get("CARGO_HOME") else Path.home() / ".cargo"
        if shutil.which("cargo", path=str(home / "bin")):
            env["PATH"] = str(home / "bin") + os.pathsep + path
    env["CARGO_TARGET_DIR"] = str(local_path(TARGET))
    env["SIMCORE_DATA"] = str(local_path(BASE))
    if offline:
        env["CARGO_NET_OFFLINE"] = "true"
        env["RUSTUP_AUTO_INSTALL"] = "0"
    return env


def toolchain(env: dict[str, str]) -> dict[str, str]:
    versions = {}
    for tool, command in (("git", "git"), ("cargo", "cargo"), ("rustc", env.get("RUSTC", "rustc"))):
        exe = shutil.which(command, path=env.get("PATH", ""))
        if not exe:
            raise RuntimeError(
                f"找不到 {tool}。需要 Git、Rust 1.88+ 和本机 C 工具链。见 README.md"
            )
        try:
            version = subprocess.check_output(
                [exe, "--version"],
                cwd=ROOT,
                env=env,
                timeout=20,
                encoding="utf-8",
                errors="replace",
            ).strip()
        except (OSError, subprocess.SubprocessError) as exc:
            raise RuntimeError(f"{tool} 无法启动，请检查安装和当前工具链 {exe}") from exc
        versions[tool] = version
    match = re.match(r"rustc (\d+)\.(\d+)", versions["rustc"])
    if not match or tuple(int(n) for n in match.groups()) < (1, 88):
        raise RuntimeError(f"需要 Rust 1.88 或更高版本，当前 {versions['rustc']}")
    return versions


def prepare_inputs(offline: bool) -> tuple[dict[str, str], dict[str, str]]:
    env = build_env(offline=offline)
    versions = toolchain(env)
    prepare_source(offline)
    archive = local_path(REFERENCES / LOCK["archive"].rsplit("/", 1)[1])
    install_tables(archive, BASE, offline=offline)
    return env, versions


def build_binary(source: Path, env: dict[str, str], *, offline: bool, test: bool = False) -> Path:
    """Take the binary Cargo actually reported, including a configured host target."""
    target = local_path(Path(env["CARGO_TARGET_DIR"]))
    cargo = shutil.which("cargo", path=env["PATH"])
    flags = ["--manifest-path", str(source / "Cargo.toml"), "--release", "--locked"]
    if offline:
        flags.append("--offline")
    try:
        output = subprocess.check_output(
            [
                cargo,
                "build",
                *flags,
                "--bin",
                LOCK["binary"],
                "--message-format=json-render-diagnostics",
            ],
            cwd=ROOT,
            env=env,
        )
        if test:
            subprocess.run(
                [cargo, "test", *flags, "--workspace", "--", "--include-ignored"],
                check=True,
                env=env,
                cwd=ROOT,
            )
    except subprocess.CalledProcessError as exc:
        hint = "离线构建还需要本机已有 Cargo 依赖缓存。" if offline else ""
        raise RuntimeError(
            f"Cargo {exc.cmd[1]} 失败。请检查上方输出、MSVC 与 Windows SDK 或系统 C 编译器。{hint}"
        ) from exc
    binaries = []
    for line in output.splitlines():
        event = json.loads(line)
        if (
            event.get("reason") == "compiler-artifact"
            and event.get("target", {}).get("name") == LOCK["binary"]
            and "bin" in event["target"].get("kind", [])
            and event.get("executable")
        ):
            binaries.append(Path(event["executable"]))
    if (
        len(binaries) != 1
        or not binaries[0].is_relative_to(target)
        or binaries[0].name != BINARY.name
    ):
        raise RuntimeError("Cargo 未返回项目内唯一的本机 simcore 可执行文件，未切换运行版本")
    return local_path(binaries[0])


def build_options(description: str, *, research: bool) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--activate", action="store_true", help="显式切换到指定构建，旧版另存")
    parser.add_argument("--offline", action="store_true", help="仅使用本机文件和 Cargo 缓存")
    parser.add_argument("--restore", metavar="SHA256", help="从归档恢复指定版本，须显式 --activate")
    if not research:
        parser.add_argument("--test-upstream", action="store_true", help="先通过上游测试再发布")
    args = parser.parse_args()
    if args.restore is not None and (not args.activate or getattr(args, "test_upstream", False)):
        parser.error("--restore 必须指定 --activate，不能与 --test-upstream 同用")
    return args


def report(result: dict) -> None:
    print(json.dumps(result, ensure_ascii=False, indent=2))


def run_cli(entry) -> None:
    try:
        entry()
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, tarfile.TarError) as exc:
        raise SystemExit(f"准备失败，详见 README.md。{exc}") from None


def main() -> None:
    args = build_options(__doc__, research=False)
    if args.restore is not None:
        report(restore_engine(args.restore, research=False, activate=args.activate))
        return
    env, versions = prepare_inputs(args.offline)
    exe = build_binary(SOURCE, env, offline=args.offline, test=args.test_upstream)
    result = publish_verified(exe, research=False, activate=args.activate)
    report({**result, "toolchain": versions})


if __name__ == "__main__":
    run_cli(main)
