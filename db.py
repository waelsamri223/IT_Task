"""SQLite data layer for the IT team task dashboard."""
import sqlite3
from datetime import datetime, date
from pathlib import Path

DB_PATH = Path(__file__).parent / "tasks.db"

# Branches the IT team supports
BRANCHES = [
    "Laysen Valley",
    "Faisallia Tower",
    "Lumiere",
    "Staff Accommodation",
    "Head Office",
]

# Statuses per task type (ordered flow)
REQUEST_STATUSES = ["New", "Approved", "In Progress", "Delivered", "Cancelled"]
PROBLEM_STATUSES = ["Open", "Investigating", "Fix Deployed", "Resolved", "Cancelled"]

# Statuses that mean the task is finished (not counted as overdue)
DONE_STATUSES = {"Delivered", "Resolved", "Cancelled"}


def get_conn():
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db():
    conn = get_conn()
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            type TEXT NOT NULL CHECK (type IN ('request', 'problem')),
            title TEXT NOT NULL,
            description TEXT DEFAULT '',
            branch TEXT NOT NULL,
            requester TEXT DEFAULT '',
            due_date TEXT,
            status TEXT NOT NULL,
            resolution_note TEXT DEFAULT '',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        )
        """
    )
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS comments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
            body TEXT NOT NULL,
            created_at TEXT NOT NULL
        )
        """
    )
    conn.execute("CREATE INDEX IF NOT EXISTS idx_comments_task ON comments(task_id)")
    # Feed of changes, polled by every open dashboard to notify teammates.
    # No foreign key: the entry must survive the ticket being deleted.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS activity (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            task_id INTEGER,
            kind TEXT NOT NULL,
            message TEXT NOT NULL,
            actor_name TEXT DEFAULT '',
            client_id TEXT DEFAULT '',
            created_at TEXT NOT NULL
        )
        """
    )
    conn.commit()
    conn.close()


def _now():
    return datetime.now().isoformat(timespec="seconds")


# Comment count plus the newest comment's time, which the dashboard uses to
# show a "new update" tick until the ticket is opened.
_COMMENT_COLS = (
    "(SELECT COUNT(*) FROM comments c WHERE c.task_id = t.id) AS comment_count, "
    "(SELECT MAX(c.created_at) FROM comments c WHERE c.task_id = t.id) AS last_comment_at"
)


def list_tasks(task_type=None, branch=None, status=None, search=None):
    conn = get_conn()
    sql = f"SELECT t.*, {_COMMENT_COLS} FROM tasks t"
    clauses, params = [], []
    if task_type:
        clauses.append("t.type = ?")
        params.append(task_type)
    if branch:
        clauses.append("t.branch = ?")
        params.append(branch)
    if status:
        clauses.append("t.status = ?")
        params.append(status)
    if search:
        clauses.append(
            "(t.title LIKE ? OR t.description LIKE ? OR t.requester LIKE ?)"
        )
        like = f"%{search}%"
        params.extend([like, like, like])
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY datetime(t.created_at) DESC"
    rows = [dict(r) for r in conn.execute(sql, params).fetchall()]
    conn.close()
    for r in rows:
        r["overdue"] = _is_overdue(r)
    return rows


def _is_overdue(task):
    due = task.get("due_date")
    if not due:
        return False
    try:
        due_date = date.fromisoformat(due)
    except ValueError:
        return False
    return due_date < date.today() and task["status"] not in DONE_STATUSES


def get_task(task_id):
    conn = get_conn()
    row = conn.execute(
        f"SELECT t.*, {_COMMENT_COLS} FROM tasks t WHERE t.id = ?",
        (task_id,),
    ).fetchone()
    conn.close()
    if not row:
        return None
    task = dict(row)
    task["overdue"] = _is_overdue(task)
    return task


def statuses_for(task_type):
    return PROBLEM_STATUSES if task_type == "problem" else REQUEST_STATUSES


def create_task(data):
    task_type = data["type"]
    status = data.get("status") or statuses_for(task_type)[0]
    now = _now()
    conn = get_conn()
    cur = conn.execute(
        """INSERT INTO tasks
           (type, title, description, branch, requester, due_date, status,
            resolution_note, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?)""",
        (
            task_type,
            data["title"].strip(),
            data.get("description", ""),
            data["branch"],
            data.get("requester", ""),
            data.get("due_date") or None,
            status,
            data.get("resolution_note", ""),
            now,
            now,
        ),
    )
    conn.commit()
    new_id = cur.lastrowid
    conn.close()
    return get_task(new_id)


def update_task(task_id, data):
    existing = get_task(task_id)
    if not existing:
        return None
    task_type = data.get("type", existing["type"])
    conn = get_conn()
    conn.execute(
        """UPDATE tasks SET type=?, title=?, description=?, branch=?, requester=?,
           due_date=?, status=?, resolution_note=?, updated_at=? WHERE id=?""",
        (
            task_type,
            data["title"].strip(),
            data.get("description", existing["description"]),
            data["branch"],
            data.get("requester", existing["requester"]),
            data.get("due_date") or None,
            data.get("status", existing["status"]),
            data.get("resolution_note", existing["resolution_note"]),
            _now(),
            task_id,
        ),
    )
    conn.commit()
    conn.close()
    return get_task(task_id)


def delete_task(task_id):
    conn = get_conn()
    cur = conn.execute("DELETE FROM tasks WHERE id = ?", (task_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ------------------------------------------------------------ comments -----
def list_comments(task_id):
    conn = get_conn()
    rows = conn.execute(
        "SELECT * FROM comments WHERE task_id = ? ORDER BY datetime(created_at) ASC, id ASC",
        (task_id,),
    ).fetchall()
    conn.close()
    return [dict(r) for r in rows]


def add_comment(task_id, body):
    if not get_task(task_id):
        return None
    conn = get_conn()
    cur = conn.execute(
        "INSERT INTO comments (task_id, body, created_at) VALUES (?,?,?)",
        (task_id, body.strip(), _now()),
    )
    conn.commit()
    new_id = cur.lastrowid
    conn.close()
    return get_comment(new_id)


def get_comment(comment_id):
    conn = get_conn()
    row = conn.execute("SELECT * FROM comments WHERE id = ?", (comment_id,)).fetchone()
    conn.close()
    return dict(row) if row else None


def delete_comment(comment_id):
    conn = get_conn()
    cur = conn.execute("DELETE FROM comments WHERE id = ?", (comment_id,))
    conn.commit()
    conn.close()
    return cur.rowcount > 0


# ------------------------------------------------------------ activity -----
ACTIVITY_KEEP = 500   # older entries are pruned


def add_activity(task_id, kind, message, actor_name="", client_id=""):
    conn = get_conn()
    conn.execute(
        """INSERT INTO activity (task_id, kind, message, actor_name, client_id, created_at)
           VALUES (?,?,?,?,?,?)""",
        (task_id, kind, message, actor_name, client_id, _now()),
    )
    conn.execute(
        "DELETE FROM activity WHERE id <= (SELECT MAX(id) FROM activity) - ?",
        (ACTIVITY_KEEP,),
    )
    conn.commit()
    conn.close()


def list_activity(after=0, client_id="", limit=30):
    """Activity entries, oldest first. after=0 returns the newest `limit`.
    Entries made by the asking browser are flagged mine=True (shown, not alerted)."""
    conn = get_conn()
    if after:
        rows = conn.execute(
            "SELECT * FROM activity WHERE id > ? ORDER BY id ASC LIMIT ?",
            (after, limit),
        ).fetchall()
    else:
        rows = conn.execute(
            """SELECT * FROM (SELECT * FROM activity ORDER BY id DESC LIMIT ?)
               ORDER BY id ASC""",
            (limit,),
        ).fetchall()
    latest = conn.execute("SELECT COALESCE(MAX(id), 0) FROM activity").fetchone()[0]
    conn.close()
    items = [dict(r) for r in rows]
    for it in items:
        it["mine"] = bool(client_id) and it.pop("client_id", "") == client_id
    return {"latest": latest, "items": items}
