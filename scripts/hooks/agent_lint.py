#!/usr/bin/env python3
"""Antigravity lint hook.

`record` (PostToolUse on file edits): remembers which file the agent edited.
`stop`   (Stop): lints the edited files; on findings it answers
         {"decision": "continue", "reason": ...} so the agent fixes them before
         ending. The same findings are reported only once (loop guard).

Linter: Biome or ESLint from node_modules, else a pinned Biome via npx.
"""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

LINTABLE = {".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".json", ".css"}


def root() -> Path:
    out = subprocess.run(["git", "rev-parse", "--show-toplevel"], capture_output=True, text=True)
    return Path(out.stdout.strip() or ".")


ROOT = root()
STATE = ROOT / ".git" / "agent-hooks"


def event() -> dict:
    try:
        return json.load(sys.stdin)
    except (json.JSONDecodeError, ValueError):
        return {}


def record(ev: dict) -> None:
    args = (ev.get("toolCall") or {}).get("args") or {}
    target = args.get("TargetFile") or args.get("AbsolutePath")
    if target and Path(target).suffix in LINTABLE:
        STATE.mkdir(parents=True, exist_ok=True)
        with (STATE / "edited").open("a") as fh:
            fh.write(str(Path(target).resolve()) + "\n")
    print("{}")


def linter(files: list[str]) -> list[str] | None:
    bin_dir = ROOT / "node_modules" / ".bin"
    if (bin_dir / "biome").exists():
        return [str(bin_dir / "biome"), "check", "--no-errors-on-unmatched", "--reporter=github", "--max-diagnostics=30", *files]
    if (bin_dir / "eslint").exists():
        return [str(bin_dir / "eslint"), "--no-warn-ignored", "--format=unix", *[f for f in files if not f.endswith((".json", ".css"))]]
    # No local linter yet: a pinned Biome through npx (downloaded once, then cached).
    return ["npx", "--yes", "@biomejs/biome@2.3.8", "check", "--no-errors-on-unmatched", "--reporter=github", "--max-diagnostics=30", *files]


def stop(ev: dict) -> None:
    edited_log = STATE / "edited"
    files = sorted({f for f in edited_log.read_text().split("\n") if f and Path(f).exists()}) if edited_log.exists() else []
    files = [f for f in files if "node_modules" not in f and Path(f).is_relative_to(ROOT)]
    cmd = linter(files) if files else None
    if not cmd:
        print("{}")
        return
    res = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True, stdin=subprocess.DEVNULL)
    guard = STATE / "last-lint-failure"
    if res.returncode == 0:
        edited_log.unlink(missing_ok=True)
        guard.unlink(missing_ok=True)
        print("{}")
        return
    lines = (res.stdout + res.stderr).splitlines()
    report = "\n".join(ln for ln in lines if not ln.startswith("Checked "))[-4000:]
    digest = hashlib.sha256(report.encode()).hexdigest()
    if guard.exists() and guard.read_text() == digest:
        print("{}")  # same findings already reported: let the agent stop
        return
    guard.write_text(digest)
    print(json.dumps({
        "decision": "continue",
        "reason": "Lint failed on the files you edited (auto-fix: npx @biomejs/biome@2.3.8 check --write <file>). Fix these findings, then finish:\n" + report,
    }))


if __name__ == "__main__":
    ev = event()
    {"record": record, "stop": stop}[sys.argv[1]](ev)
