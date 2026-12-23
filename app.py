"""FastAPI backend for the IT Team Task Dashboard."""
import hashlib
import hmac
import os
import secrets
import socket
from pathlib import Path
from typing import Optional, Literal
from urllib.parse import unquote

from fastapi import FastAPI, Depends, Form, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from fastapi.templating import Jinja2Templates
from pydantic import BaseModel, Field, field_validator

import db
import email_reader

BASE_DIR = Path(__file__).parent

# Shared team password. Override with the IT_PASSWORD env var.
TEAM_PASSWORD = os.environ.get("IT_PASSWORD", "itteam2026")
COOKIE_NAME = "it_session"

# Bind on every interface by default so teammates on the network can connect.
HOST = os.environ.get("IT_HOST", "0.0.0.0")
PORT = int(os.environ.get("IT_PORT", "8000"))
# File watching restarts the server on every edit, which logs the whole team
# out mid-shift, so it is opt-in: IT_RELOAD=1 python app.py
RELOAD = os.environ.get("IT_RELOAD", "0") == "1"


def _session_secret() -> bytes:
    """Stable signing key, kept in secret.key so restarts do not log people out."""
    env = os.environ.get("IT_SECRET")
    if env:
        return env.encode()
    f = BASE_DIR / "secret.key"
    if f.exists():
        value = f.read_text().strip()
        if value:
            return value.encode()
    value = secrets.token_hex(32)
    f.write_text(value)
    return value.encode()


SESSION_SECRET = _session_secret()

app = FastAPI(title="IT Team Task Dashboard")
app.mount("/static", StaticFiles(directory=BASE_DIR / "static"), name="static")
templates = Jinja2Templates(directory=str(BASE_DIR / "templates"))

db.init_db()


# -------------------------------------------------------- asset version ----
def asset_version() -> str:
    """Bust cached CSS/JS/logo whenever any of them changes on disk."""
    parts = []
    for name in ("style.css", "app.js", "logo.png"):
        f = BASE_DIR / "static" / name
        parts.append(f"{name}:{int(f.stat().st_mtime)}" if f.exists() else name)
    return hashlib.md5("|".join(parts).encode()).hexdigest()[:8]


# ---------------------------------------------------------------- auth ------
def _make_token() -> str:
    payload = f"it-team:{TEAM_PASSWORD}"
    sig = hmac.new(SESSION_SECRET, payload.encode(), hashlib.sha256).hexdigest()[:32]
    return f"{payload}:{sig}"


def is_logged_in(request: Request) -> bool:
    token = request.cookies.get(COOKIE_NAME)
    if not token:
        return False
    expected = _make_token()
    return hmac.compare_digest(token, expected)


def require_auth(request: Request):
    if not is_logged_in(request):
        raise HTTPException(status_code=401, detail="Not authenticated")


# --------------------------------------------------------------- models -----
class TaskIn(BaseModel):
    type: Literal["request", "problem"]
    title: str = Field(min_length=1, max_length=200)
    description: str = ""
    branch: str
    requester: str = ""
    due_date: Optional[str] = None
    status: Optional[str] = None
    resolution_note: str = ""

    def validated(self) -> dict:
        if self.branch not in db.BRANCHES:
            raise HTTPException(422, f"Unknown branch: {self.branch}")
        allowed = db.statuses_for(self.type)
        if self.status and self.status not in allowed:
            raise HTTPException(422, f"Status '{self.status}' is not valid for a {self.type}")
        if self.due_date:
            try:
                from datetime import date

                date.fromisoformat(self.due_date)
            except ValueError:
                raise HTTPException(422, "due_date must be YYYY-MM-DD")
        return self.model_dump()


class CommentIn(BaseModel):
    body: str = Field(min_length=1, max_length=2000)

    @field_validator("body")
    @classmethod
    def _not_blank(cls, v: str) -> str:
        if not v.strip():
            raise ValueError("Comment cannot be empty")
        return v.strip()


class EmailIn(BaseModel):
    text: str = Field(min_length=1, max_length=20000)


# ---------------------------------------------------------------- pages -----
@app.get("/", response_class=HTMLResponse)
def index(request: Request):
    if not is_logged_in(request):
        return RedirectResponse("/login", status_code=302)
    return templates.TemplateResponse(
        request,
        "dashboard.html",
        {
            "app_version": asset_version(),
            "branches": db.BRANCHES,
            "request_statuses": db.REQUEST_STATUSES,
            "problem_statuses": db.PROBLEM_STATUSES,
        },
    )


@app.get("/login", response_class=HTMLResponse)
def login_page(request: Request):
    if is_logged_in(request):
        return RedirectResponse("/", status_code=302)
    return templates.TemplateResponse(
        request, "login.html", {"app_version": asset_version()}
    )


@app.post("/login")
def login_submit(request: Request, password: str = Form("")):
    if not hmac.compare_digest(password, TEAM_PASSWORD):
        return templates.TemplateResponse(
            request, "login.html", {"app_version": asset_version(), "error": "Wrong password"}, status_code=401
        )
    response = RedirectResponse("/", status_code=302)
    response.set_cookie(COOKIE_NAME, _make_token(), httponly=True, samesite="lax", max_age=86400)
    return response


@app.post("/logout")
def logout():
    response = RedirectResponse("/login", status_code=302)
    response.delete_cookie(COOKIE_NAME)
    return response


# ----------------------------------------------------------------- api ------
@app.get("/api/tasks", dependencies=[Depends(require_auth)])
def api_list_tasks(
    type: Optional[str] = None,
    branch: Optional[str] = None,
    status: Optional[str] = None,
    q: Optional[str] = None,
):
    return db.list_tasks(task_type=type, branch=branch, status=status, search=q)


@app.get("/api/meta", dependencies=[Depends(require_auth)])
def api_meta():
    return {
        "branches": db.BRANCHES,
        "statuses": {"request": db.REQUEST_STATUSES, "problem": db.PROBLEM_STATUSES},
        "done": sorted(db.DONE_STATUSES),
    }


@app.get("/api/tasks/{task_id}", dependencies=[Depends(require_auth)])
def api_get_task(task_id: int):
    task = db.get_task(task_id)
    if not task:
        raise HTTPException(404, "Task not found")
    return task


@app.post("/api/tasks", status_code=201, dependencies=[Depends(require_auth)])
def api_create_task(payload: TaskIn, request: Request):
    task = db.create_task(payload.validated())
    _log(request, task, "created", f"added a new {task['type']} {_ref(task)} at {task['branch']}")
    return task


@app.post("/api/parse-email", dependencies=[Depends(require_auth)])
def api_parse_email(payload: EmailIn):
    """Suggest ticket fields for a pasted email. Saves nothing."""
    return email_reader.parse_pasted(payload.text)


@app.put("/api/tasks/{task_id}", dependencies=[Depends(require_auth)])
def api_update_task(task_id: int, payload: TaskIn, request: Request):
    before = db.get_task(task_id)
    task = db.update_task(task_id, payload.validated())
    if not task:
        raise HTTPException(404, "Task not found")
    changed = [label for field, label in _FIELD_LABELS.items()
               if (before.get(field) or "") != (task.get(field) or "")]
    if changed == ["status"]:
        _log(request, task, "status", f"moved {_ref(task)} to {task['status']}")
    elif changed:
        if "status" in changed:
            changed[changed.index("status")] = f"status → {task['status']}"
        _log(request, task, "updated", f"edited {_ref(task)} ({', '.join(changed)})")
    return task


@app.delete("/api/tasks/{task_id}", dependencies=[Depends(require_auth)])
def api_delete_task(task_id: int, request: Request):
    task = db.get_task(task_id)
    if not task or not db.delete_task(task_id):
        raise HTTPException(404, "Task not found")
    _log(request, task, "deleted", f"deleted {_ref(task)}")
    return {"deleted": task_id}


@app.get("/api/tasks/{task_id}/comments", dependencies=[Depends(require_auth)])
def api_list_comments(task_id: int):
    if not db.get_task(task_id):
        raise HTTPException(404, "Task not found")
    return db.list_comments(task_id)


@app.post("/api/tasks/{task_id}/comments", status_code=201, dependencies=[Depends(require_auth)])
def api_add_comment(task_id: int, payload: CommentIn, request: Request):
    comment = db.add_comment(task_id, payload.body)
    if not comment:
        raise HTTPException(404, "Task not found")
    body = comment["body"]
    snippet = body if len(body) <= 80 else body[:77] + "..."
    task = db.get_task(task_id)
    _log(request, task, "comment", f"commented on {_ref(task)}: \"{snippet}\"")
    return comment


@app.delete("/api/comments/{comment_id}", dependencies=[Depends(require_auth)])
def api_delete_comment(comment_id: int, request: Request):
    comment = db.get_comment(comment_id)
    if not comment or not db.delete_comment(comment_id):
        raise HTTPException(404, "Comment not found")
    task = db.get_task(comment["task_id"])
    if task:
        _log(request, task, "comment", f"removed a comment on {_ref(task)}")
    return {"deleted": comment_id}


@app.get("/api/notifications", dependencies=[Depends(require_auth)])
def api_notifications(request: Request, after: int = 0, limit: int = 30):
    """Recent changes; the asking browser's own ones are flagged mine=True."""
    client_id, _ = _actor(request)
    return db.list_activity(after=after, client_id=client_id, limit=max(1, min(limit, 100)))


# ------------------------------------------------------- notifications ----
# Every browser sends a random X-Client-Id (so it is not notified about its own
# changes) and the optional display name the person typed in the bell panel.
_FIELD_LABELS = {
    "type": "type",
    "title": "title",
    "description": "description",
    "branch": "branch",
    "requester": "requested by",
    "due_date": "due date",
    "status": "status",
    "resolution_note": "notes",
}


def _actor(request: Request) -> tuple[str, str]:
    client_id = request.headers.get("x-client-id", "")[:64]
    name = unquote(request.headers.get("x-user-name", "")).strip()[:40]
    return client_id, name


def _ref(task: dict) -> str:
    title = task["title"] if len(task["title"]) <= 60 else task["title"][:57] + "..."
    return f"#{task['id']} \"{title}\""


def _log(request: Request, task: dict, kind: str, message: str) -> None:
    client_id, name = _actor(request)
    db.add_activity(task["id"], kind, message, actor_name=name, client_id=client_id)


def lan_addresses() -> list[str]:
    """Best-effort list of this machine's network addresses for the banner."""
    ips: list[str] = []
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))          # no traffic is sent, just picks the iface
        ips.append(s.getsockname()[0])
        s.close()
    except OSError:
        pass
    try:
        for ip in socket.gethostbyname_ex(socket.gethostname())[2]:
            # skip loopback and APIPA (169.254.x) addresses, which peers cannot reach
            if ip.startswith("127.") or ip.startswith("169.254.") or ip in ips:
                continue
            ips.append(ip)
    except OSError:
        pass
    return ips


def _startup_banner() -> None:
    print("\n  IT Team Task Dashboard is running")
    print(f"  This computer : http://localhost:{PORT}")
    for ip in lan_addresses():
        print(f"  For teammates : http://{ip}:{PORT}")
    print(f"  (or by name)    http://{socket.gethostname()}:{PORT}")
    print("  They need this machine's team password to log in.\n")


if __name__ == "__main__":
    import uvicorn

    _startup_banner()
    uvicorn.run("app:app", host=HOST, port=PORT, reload=RELOAD)
