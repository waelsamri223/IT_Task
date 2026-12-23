# IT Team Task Dashboard

A small dashboard for the IT team to log and track **requests** and **problems** across branches,
branded for **Bayt Altawabel** (logo in `static/logo.png`).

Built with FastAPI (Python) + SQLite, served as plain HTML/CSS/JS pages.

## Brand look

The palette is sampled straight from the logo (see the CSS variables at the top of
`static/style.css`):

| Token | Value | Used for |
|---|---|---|
| `--teal` | `#003030` | wordmark, headings, primary buttons, card titles |
| `--gold` | `#c09868` | accents, top-bar rule, focus ring, Add Request button |
| `--gold-dark` | `#806038` | request cards/badges, field labels |
| `--clay` | `#9e3b2e` | problems, overdue chips |
| `--bg` / `--surface-warm` | `#f6f1e7` / `#faf6ee` | cream page background, chips, table header |

Headings, card titles and badges use a serif stack (Georgia) to match the logo wordmark;
body text stays sans-serif for readability. The logo appears on the login card and in the
top bar, and doubles as the favicon. Static asset URLs carry a `?v=` hash derived from the
file mtimes, so editing CSS/JS/logo is picked up without a hard refresh.

## Run it

```bash
pip install -r requirements.txt
python app.py
```

The terminal prints the address to share, e.g.:

```
  IT Team Task Dashboard is running
  This computer : http://localhost:8000
  For teammates : http://192.168.23.239:8000
```

Default password is `itteam2026`. Change it without touching the code:

```bash
IT_PASSWORD="your-team-password" python app.py
```

The SQLite file `tasks.db` is created automatically in this folder on first run.

## Sharing it with a teammate on the network

The server already listens on every interface, so one firewall rule is all that is needed:

```powershell
# one time, from an Administrator PowerShell (or just double-click / run it and accept UAC)
powershell -ExecutionPolicy Bypass -File lan_firewall.ps1
```

Then the other person opens `http://<your-ip>:8000` from any browser on the network and uses the
same team password. No install is needed on their machine.

Settings via environment variables:

| Variable | Default | Purpose |
|---|---|---|
| `IT_PASSWORD` | `itteam2026` | shared team login password |
| `IT_HOST` | `0.0.0.0` | `127.0.0.1` to keep it local-only |
| `IT_PORT` | `8000` | port for the app and the firewall rule |
| `IT_RELOAD` | `0` | `1` to auto-restart on code edits (dev only; it logs everyone out) |
| `IT_SECRET` | from `secret.key` | session signing key override |

Notes for shared use:

- The signing key is stored in `secret.key`, so restarting the server no longer logs the team out.
  Delete that file to force everyone to log in again.
- Traffic is plain HTTP, fine inside the office network but not for the open internet; keep
  `IT_HOST=0.0.0.0` off public connections or put it behind a VPN/reverse proxy if needed.
- The IP above is usually dynamic. For a stable address, set a static IP or DHCP reservation for
  this machine, or use its hostname (`http://<computername>:8000`).
- Everyone works from one shared `tasks.db`; the last save wins if two people edit the same ticket,
  and new tickets from the other person appear after a refresh.
- Your PC must stay on and the server running for teammates to reach it.

## How it works

**Adding a task** — two buttons in the top bar: `+ Add Request` and `+ Add Problem`.
Both open the same form, pre-set to that type; the type can still be switched inside the form.

**Add from email** — click the button (or press `E`), paste an email and the form is filled in with
type, title, description, branch and requester. Nothing is saved until you check it and press Save.
The text is read on this server by the rules in `email_reader.py`; it is not sent anywhere else.

**Fields**: title, description, branch, requested by / reported by, due date, status, and notes.

**Branches**: Laysen Valley, Faisallia Tower, Lumiere, Staff Accommodation, Head Office
(edit the list in `db.py` → `BRANCHES`).

**Status flow differs by type**:

| Request | Problem |
|---|---|
| New | Open |
| Approved | Investigating |
| In Progress | Fix Deployed |
| Delivered | Resolved |
| Cancelled | Cancelled |

**Closing documentation** — one field, labeled per type: *Delivery notes* for requests,
*Resolution notes* for problems. Fill it in when moving to Delivered / Resolved.

**Viewing** — open tickets show on a **Kanban board** with four columns: **Open**, **In Progress**,
**Done**, **Cancelled**. Each ticket is a card carrying the drag handle, Request/Problem badge, ticket number,
title, description, branch / requester / due-date chips, the closing note block (when filled), a
status dropdown and a **Comments (n)** button. Overdue cards get a red OVERDUE chip and a light-red
background. A **Board / Table** toggle in the filter bar switches to the compact table view, and the
choice is remembered while the tab is open.

**Moving a ticket** — drag a card from one column to another and release; the status is saved
immediately and a toast confirms the move (e.g. `Moved to "In Progress"`). The lane a card sits in
also holds its sub-statuses in the dropdown, so nothing is lost:

| Column | Request statuses | Problem statuses |
|---|---|---|
| Open | New, Approved | Open |
| In Progress | In Progress | Investigating, Fix Deployed |
| Done | Delivered | Resolved |
| Cancelled | Cancelled | Cancelled |

Dropping into a column sets that column's first status, then use the card's dropdown to pick the
exact one (for example Open → Approved). The same moves are possible from the table's status
dropdown, and on narrow screens the four columns stack vertically.

Board cards have no Edit / Delete buttons — open a ticket with its title or the Comments button and
use **Edit ticket** in the detail view (Edit/Delete stay on the table view).

**Comments** — clicking a ticket title (or its **Comments (n)** button) opens the ticket detail view
with the full conversation: every team member sees the same thread, each comment showing only its
date and time (no author, since the dashboard uses one shared team login). Comments can be posted
from the box at the bottom and removed individually. The comment count is visible on the card and
in the table without opening the ticket, and deleting a ticket removes its comments.

Filters (type, branch, status), live text search and an "Overdue only" toggle apply to both views.
Any task whose due date has passed and is not yet Delivered/Resolved/Cancelled is highlighted in red.

## Files

| File | Purpose |
|---|---|
| `app.py` | FastAPI routes, login/session handling, request validation |
| `db.py` | SQLite schema (tasks + comments), branches and status lists, CRUD queries |
| `lan_firewall.ps1` | Opens the dashboard port in Windows Firewall (self-elevating) |
| `templates/` | `login.html`, `dashboard.html` |
| `static/` | `style.css`, `app.js`, `logo.png` |
| `tasks.db` | the data (auto-created) |
| `secret.key` | session signing key (auto-created, keep private) |

## API

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/tasks` | list, accepts `type`, `branch`, `status`, `q`; each row carries `comment_count` |
| `POST` | `/api/tasks` | create |
| `PUT` | `/api/tasks/{id}` | update |
| `DELETE` | `/api/tasks/{id}` | delete (cascades to its comments) |
| `GET` | `/api/tasks/{id}/comments` | comment thread, oldest first |
| `POST` | `/api/tasks/{id}/comments` | add a comment `{"body": "..."}` |
| `DELETE` | `/api/comments/{id}` | remove one comment |
| `GET` | `/api/meta` | branches and status lists |

All API routes require the session cookie set at login.
