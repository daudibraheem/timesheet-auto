#!/usr/bin/env python3
"""Send one approved timesheet row to the sheet.

Usage: python3 -I send_row.py payload.json

payload.json: {"date": "YYYY-MM-DD", "description": "...", "category": "...",
               "sources": ["#1234", "PROJ-42"], "leave": false, "overwrite": false}
The personal key is added here from the config, so it never appears in the chat.
"""

import json
import os
import stat
import sys
import urllib.error
import urllib.request
from pathlib import Path


def main():
    cfg_path = Path(os.environ.get("TIMESHEET_CONFIG", "~/.timesheet.json")).expanduser()
    cfg = json.loads(cfg_path.read_text())
    endpoint, key = cfg.get("endpoint", ""), cfg.get("key", "")
    if not endpoint.startswith("https://script.google.com/"):
        sys.exit("endpoint must be the Apps Script web app URL (https://script.google.com/...)")
    if len(key) < 32:
        sys.exit("key is missing from the config")
    if cfg_path.stat().st_mode & (stat.S_IRWXG | stat.S_IRWXO):
        print(f"warning: {cfg_path} is readable by others; run: chmod 600 {cfg_path}", file=sys.stderr)

    payload = json.loads(Path(sys.argv[1]).read_text())
    payload["key"] = key
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        # Apps Script answers with a 302 to the result; urllib follows it as a GET.
        with urllib.request.urlopen(req, timeout=60) as res:
            body = res.read().decode()
    except urllib.error.URLError as err:
        sys.exit(f"could not reach the sheet: {err}")

    try:
        result = json.loads(body)
    except ValueError:
        sys.exit("unexpected response (is the web app deployed with access 'Anyone'?)")
    print(json.dumps(result))
    sys.exit(0 if result.get("ok") else 1)


if __name__ == "__main__":
    main()
