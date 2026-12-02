---
name: timesheet
description: Draft today's timesheet entry from the developer's own git, GitHub, Jira and Claude Code activity, refine it with them, and send it to the team sheet once they approve. Usage: /timesheet, /timesheet YYYY-MM-DD, /timesheet leave [YYYY-MM-DD].
---

# /timesheet

Draft the developer's daily timesheet row, let them refine it, and send it only after they approve.

Scripts are in this skill's `scripts/` folder (the base directory is shown when the skill loads). Run them with `python3 -I`.

## Hard rules

- **Never send without an explicit approval** ("approve", "yes send", "looks good, send"). Changing the text is not an approval; show the new version and ask again.
- **Never print the key** or the config file's contents.
- **No personal data in the entry.** No names of clients' end users, applicants or residents; no emails, phone numbers, IDs (case or record numbers) or addresses. Refer to client staff by role ("the client's PM"), not by name. If the developer adds such a detail, rewrite it without the detail and say so.
- Session prompts are used only to understand the day. Never quote them in the entry.

## 1. Parse the arguments

- none → today (local date)
- `YYYY-MM-DD` → that day (the sheet accepts the last 7 days)
- `leave [YYYY-MM-DD]` → skip to step 6 with `{"date": ..., "leave": true}` after confirming

## 2. Load and check the config

Config: `$TIMESHEET_CONFIG` or `~/.timesheet.json`. If it's missing, copy `config.example.json` there, `chmod 600` it, and ask the developer to fill in their name, the endpoint and their key (the sheet owner sends the last two). Stop until it exists.

The row is filed under the developer in the config; the sheet decides this from their key. The GitHub and Jira accounts signed in on this machine are only sources, and they often belong to a teammate (the team shares accounts). Never stop because of that. Just note which accounts were used:
- GitHub: `gh api user -q .login`
- Jira: `atlassianUserInfo`, if the Atlassian tools are available

## 3. Collect (run these in parallel)

- Local: `python3 -I <base>/scripts/collect.py <date>`. This gives git activity on this machine (commits, merges and rebases from the reflog, plus uncommitted changes if the date is today) and the day's Claude Code sessions.
- GitHub, using the signed-in `<login>` and each repo in `github_repos`:
  - `gh search prs --repo <repo> --author <login> --created <date> --json number,title,state,url`
  - `gh search prs --repo <repo> --author <login> --merged <date> --json number,title,state,url`
  - `gh search prs --repo <repo> --reviewed-by <login> --updated <date> --json number,title,author,url` (keep the ones the developer actually reviewed that day: `gh api repos/<repo>/pulls/<n>/reviews` and check `submitted_at`)
- Jira (Atlassian tools, if available): `searchJiraIssuesUsingJql` with `assignee = currentUser() AND updated >= "<date>" AND updated < "<date+1>"`. Note status changes and comments made that day.

If one source fails, carry on with the rest and say what was missing.

### Whose work is it?

A shared account's PRs and tickets can be a mix of two people's work. Sort every GitHub or Jira item:
- **This developer's** if this machine shows it: a Claude session or local git activity touching the same PR number, ticket key, branch or topic. Put these in the draft.
- **Not sure** otherwise. Don't put these in the draft. List them under "Also on <login> / <Jira user> today; were any of these yours?" and add only the ones the developer picks.

Local git activity and Claude sessions on this machine always count as this developer's.

## 4. Draft

Write 2–6 bullet lines, outcome first, the way the team's best entries read:

- "Merged #1234: users now stay signed in when switching between the two apps."
- "Reviewed #1240 and #1241 (file upload service)."
- "Planned PROJ-42: move user records to stable ids."

Guidelines:
- Group related commits and PRs into one line. Don't list commits one by one.
- Include the PR number or ticket key whenever there is one.
- Use the sessions to add work that left no trace in GitHub or Jira (investigations, reviews, drafted docs or messages, planning). Describe it at a work level ("Investigated the failed upload reported in training").
- Don't invent anything. If the day looks thin, say so and ask what else they did (meetings, deploys, calls, helping teammates).
- Category: pick one of Feature, Bug fix, Code review, Investigation, Deployment / Ops, Meetings, Other, based on most of the day.
- Sources: the PR numbers and ticket keys used.

## 5. Refine with the developer

Show:

```
Timesheet for <date>: <developer>
• ...
• ...
Category: <category>
Sources: #..., DEV-...
Accounts used: GitHub <login>, Jira <user>

Also on these accounts today; were any of these yours?
  1. #1240 File upload service (opened)
  2. PROJ-42 moved to In Progress
```

(Leave the "Also on" block out when it's empty.)

Then ask: "Pick any of the numbered items that were yours, and tell me anything to add or change. Say approve to send."
Apply their changes (keeping the hard rules) and show the full updated draft each time.

## 6. Send

After explicit approval, write the payload to a temp file and send it:

```bash
python3 -I <base>/scripts/send_row.py /tmp/timesheet-<date>.json
```

Payload: `{"date": "...", "description": "• line\n• line", "category": "...", "sources": ["#...", "DEV-..."]}`

Results:
- `ok: true` → "Saved to the sheet (row N)." Delete the temp file.
- `row_has_manual_entry` → show the existing text and ask whether to replace it. Resend with `"overwrite": true` only if they say yes.
- `unknown_key` → the key is wrong or revoked; ask the sheet owner for a new one.
- Anything else → show the error message and stop.
