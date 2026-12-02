#!/usr/bin/env python3
"""Collect one day's local work for /timesheet: git commits and Claude Code sessions.

Usage: python3 -I collect.py [YYYY-MM-DD]

Prints a plain-text digest for Claude to draft from. Nothing leaves the machine.
GitHub and Jira are collected by the skill itself (gh and the Atlassian tools).
"""

import datetime as dt
import json
import os
import re
import subprocess
import sys
from pathlib import Path

MAX_PROMPTS_PER_SESSION = 8
MAX_PROMPT_CHARS = 240
SKIP_PREFIXES = ("<system-reminder", "<local-command", "Caveat:", "<ide_", "[Request interrupted")


def load_config():
    path = Path(os.environ.get("TIMESHEET_CONFIG", "~/.timesheet.json")).expanduser()
    if not path.exists():
        sys.exit(f"No config at {path}. Copy config.example.json there and fill it in.")
    return json.loads(path.read_text())


def day_bounds(day):
    start = dt.datetime.combine(day, dt.time.min).astimezone()
    return start, start + dt.timedelta(days=1)


REFLOG_KINDS = ("commit", "merge", "rebase", "cherry-pick", "revert")


def run_git(repo, *args):
    res = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, timeout=60)
    return res.stdout if res.returncode == 0 else ""


def git_section(cfg, day):
    """What was done in git on this machine that day, whoever the author email is.

    The reflog records local actions only, so commits fetched from teammates
    don't show up, and shared accounts don't matter.
    """
    repos = [Path(r).expanduser() for r in cfg.get("repos") or []]
    if not repos:
        return ["(git: set repos in the config)"]
    start, end = day_bounds(day)
    out = []
    for repo in repos:
        try:
            raw = run_git(repo, "reflog", "--date=iso-strict", "--format=%gd\t%h\t%gs")
        except (OSError, subprocess.TimeoutExpired) as err:
            out.append(f"{repo.name}: git failed ({type(err).__name__})")
            continue
        seen, lines = set(), []
        for line in raw.splitlines():
            parts = line.split("\t", 2)
            when = re.search(r"\{(.+)\}", parts[0]) if len(parts) == 3 else None
            if not when:
                continue
            ts = dt.datetime.fromisoformat(when.group(1)).astimezone()
            action = parts[2]
            if not (start <= ts < end) or not action.startswith(REFLOG_KINDS) or action in seen:
                continue
            seen.add(action)
            lines.append(f"  {ts:%H:%M} {parts[1]} {action}")
        lines.reverse()
        out.append(f"{repo.name}: {len(lines)} action(s) on this machine")
        out += lines
        if day == dt.date.today():
            status = run_git(repo, "status", "--short", "--branch").splitlines()
            if len(status) > 1:
                branch = status[0].removeprefix("## ")
                out.append(f"  uncommitted on {branch}: {len(status) - 1} file(s)")
                out += [f"    {s}" for s in status[1:16]]
    return out


def prompt_text(entry):
    content = (entry.get("message") or {}).get("content")
    if isinstance(content, list):
        if any(isinstance(p, dict) and p.get("type") == "tool_result" for p in content):
            return None
        content = " ".join(p.get("text", "") for p in content if isinstance(p, dict) and p.get("type") == "text")
    if not isinstance(content, str):
        return None
    text = content.strip()
    cmd = re.search(r"<command-name>(.*?)</command-name>", text, re.S)
    if cmd:
        args = re.search(r"<command-args>(.*?)</command-args>", text, re.S)
        text = f"{cmd.group(1).strip()} {args.group(1).strip() if args else ''}".strip()
    elif text.startswith(SKIP_PREFIXES):
        return None
    text = re.sub(r"<pasted_content.*?</pasted_content>", "[pasted text]", text, flags=re.S)
    text = re.sub(r"\s+", " ", text)
    return text[:MAX_PROMPT_CHARS] + ("…" if len(text) > MAX_PROMPT_CHARS else "")


def sessions_section(day):
    root = Path("~/.claude/projects").expanduser()
    start, end = day_bounds(day)
    out = []
    for path in sorted(root.glob("*/*.jsonl")):
        if dt.datetime.fromtimestamp(path.stat().st_mtime).astimezone() < start:
            continue
        title, prompts, first = None, [], None
        with path.open(errors="replace") as fh:
            for line in fh:
                try:
                    entry = json.loads(line)
                except ValueError:
                    continue
                if entry.get("type") == "ai-title":
                    title = entry.get("aiTitle") or title
                if entry.get("type") != "user" or entry.get("isMeta"):
                    continue
                ts = entry.get("timestamp")
                if not ts:
                    continue
                when = dt.datetime.fromisoformat(ts.replace("Z", "+00:00")).astimezone()
                if not (start <= when < end):
                    continue
                text = prompt_text(entry)
                if text and len(prompts) < MAX_PROMPTS_PER_SESSION:
                    first = first or when
                    prompts.append(f"    {when:%H:%M} {text}")
        if prompts:
            project = path.parent.name.rsplit("-Desktop-", 1)[-1].strip("-") or path.parent.name
            out.append(f"  [{first:%H:%M}] {project}: {title or '(untitled)'}")
            out += prompts
    return out or ["  (no Claude Code sessions with prompts on this day)"]


def main():
    day = dt.date.fromisoformat(sys.argv[1]) if len(sys.argv) > 1 else dt.date.today()
    cfg = load_config()
    print(f"# Local work for {day.isoformat()} ({cfg.get('developer', '?')})\n")
    print("## Git activity on this machine")
    print("\n".join(git_section(cfg, day)))
    print("\n## Claude Code sessions (your prompts, trimmed)")
    print("\n".join(sessions_section(day)))


if __name__ == "__main__":
    main()
