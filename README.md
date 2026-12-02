# Timesheet automation

Each developer runs `/timesheet` in Claude Code. It drafts the day's entry from their git, GitHub, Jira and Claude Code activity. They refine it in chat and approve it, and the row is written to the team sheet. In Rocket.Chat, each day gets one thread: a 9 pm reminder naming who is missing, a confirmation for each submission, and a 10 am follow-up.

```
apps-script/          Sheet side: receives rows, reminders, missing check
plugins/timesheet/    Claude Code plugin with the /timesheet skill
```

## 1. Sheet owner setup (once)

1. Lock down the sheet: Share → General access → **Restricted**. Add the people who need it.
2. File → Settings → time zone → your team's time zone. In Apps Script → Project Settings, set the same time zone (trigger hours follow it).
3. Extensions → **Apps Script**. **Add a new file** (+ → Script) called `Timesheet` and paste `apps-script/Code.gs` into it. Don't replace the existing `Code.gs`, which holds `addMonthSheet`. If the project already has an `onOpen`, move the `Timesheet` menu lines into that one and delete the copy in `Timesheet.gs`.
4. In Project Settings, tick "Show appsscript.json". **Add only the `webapp` block** from `apps-script/appsscript.json` to the existing manifest; keep everything else. Save.
5. Rows go to the month tab for each entry's date ("December 2026"), so run `addMonthSheet` at the start of each month. A submission for a month with no tab is refused with a clear message. Check `CONFIG.CATEGORIES`, and if column D has a dropdown, add the new categories to it.
6. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone**. Authorize, then copy the `/exec` URL. That URL is the `endpoint` for everyone.
7. Reload the sheet. A **Timesheet** menu appears:
   - **Add developer** for each person, using their name exactly as in column B. Send each person their key privately.
   - **Connect Rocket.Chat**: server URL, your user ID and personal access token (Profile → Personal Access Tokens), and the channel (default `timesheets`). It checks the token before saving. Messages are posted as you.
   - **Install daily triggers**: the reminder at 21:00 and the missing check at 10:00, on weekdays.
   - If another bot already sends a timesheet reminder, turn it off, or the team gets two reminders.

Rocket.Chat flow: each day gets one thread in the channel. The 21:00 reminder starts or bumps it and lists who is still missing. Each submission replies "✅ <name> submitted". The 10:00 check replies in the previous day's thread.

Only you should be an **editor** of the sheet. Editors can open the script and read its stored tokens and keys. Developers don't need edit access any more, since `/timesheet` writes for them; make them viewers.

Columns E–G (Status, Submitted at, Sources) are added on the first submission. Hand-written rows are never overwritten unless the developer confirms it.

After editing `Code.gs`, use Deploy → Manage deployments → Edit → **New version**, so the URL stays the same.

## 2. Developer setup (once per person, on their own machine and login)

```bash
claude plugin marketplace add <this repo, e.g. org/timesheet-automation>
claude plugin install timesheet@team-tools
cp <plugin>/skills/timesheet/config.example.json ~/.timesheet.json && chmod 600 ~/.timesheet.json
# fill in: your name (as in the sheet), endpoint, key, repo paths
```

Also needed: `gh` and the Atlassian (Jira) MCP signed in on the machine. They can be a shared teammate account. The row is always filed under the name tied to your key. Items from a shared account that this machine's git or Claude sessions don't back up are shown as "were any of these yours?" rather than added automatically.

## 3. Daily use

| Command | Does |
|---|---|
| `/timesheet` | Draft today, refine, approve, send |
| `/timesheet 2026-11-27` | Same for a past day (up to 7 days back) |
| `/timesheet leave` | Mark today as leave |

## Privacy

- Collection runs on the developer's machine. Only the approved text, category and PR or ticket numbers are sent to the sheet.
- The skill leaves out names of clients' end users, contact details and IDs, and never quotes session prompts.
- Keys are stored in Script Properties (visible only to the script's editors) and in each developer's `~/.timesheet.json` (chmod 600).
