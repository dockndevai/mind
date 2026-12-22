"""The OpenHands desk: OpenHands' own server and its Agent Canvas screen, showing MIND's jobs. View-only.

Stock Agent Canvas lets whoever has the page start agents in bypassPermissions mode, run shell commands and read files.
That would go round MIND's approvals, budgets and kill switch. So OpenHands' server is never exposed as it is. This
program wraps it, on 127.0.0.1 only:

- the page may read conversations, projects and what the screen needs to draw them (`READABLE`). Every other request is
  refused, and what a page sends over the live event socket is dropped, because there it would be a message to the agent;
- `POST /mind/runs` is the one way in: MIND's driver shows a run it is about to make, and `/mind/runs/passed` says it
  did its work. The driver names a socket, never a command, and Claude Code itself runs in the driver's process, under
  the job's own rules (see driver.py).

MIND starts it when it is not running (src/openhands-desk.ts). It ends itself after an update, once no run is on it.

Usage: desk.py <dir>. `<dir>/desk.json` holds the port and two keys: `viewKey`, which the page carries, and `driverKey`.
"""

import asyncio
import json
import mimetypes
import os
import re
import secrets
import signal
import socket
import sys
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode
from uuid import UUID

ROOT = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
STATE = ROOT / "state"
os.environ.update(
    OH_PERSISTENCE_DIR=str(STATE / "settings"),  # not the user's own ~/.openhands
    OPENHANDS_SUPPRESS_BANNER="1",
    DO_NOT_TRACK="1",
    OH_TELEMETRY_CONSENT="denied",
    OH_TELEMETRY_CONSENT_MODE="override",
)

SETTINGS = json.loads((ROOT / "desk.json").read_text("utf-8"))
# Taken before OpenHands loads, which can take a minute on a busy machine: a second desk started meanwhile ends here.
LISTENER = socket.socket()
LISTENER.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    LISTENER.bind(("127.0.0.1", SETTINGS["port"]))
    LISTENER.listen(128)
except OSError as e:
    sys.exit(f"port {SETTINGS['port']} is taken, by a desk that is already running or another program: {e}")

import httpx  # noqa: E402
import uvicorn  # noqa: E402
from openhands.agent_server import project_service  # noqa: E402
from openhands.agent_server.api import create_app  # noqa: E402
from openhands.agent_server.config import Config  # noqa: E402
from openhands.agent_server.server_context import server_context_of  # noqa: E402

# OpenHands would ask a model, on an API key MIND has none of, whether each run left something for the user. MIND knows.
project_service.make_resolution_judge = lambda *_, **__: None

DRIVER = Path(__file__).resolve().parent / "driver.py"
API = ("/api", "/sockets", "/server_info", "/health", "/alive", "/ready", "/docs", "/redoc", "/openapi.json", "/static", "/v1", "/mcp")
ID = r"[0-9a-fA-F-]{32,36}"
READABLE = re.compile(
    rf"^/(server_info|health|alive|ready"
    rf"|api/conversations(/(search|count|{ID}(/(events(/(search|count|{ID}))?|agent_final_response))?))?"
    rf"|api/projects(/(summaries|{ID}(/(conversations|usage))?))?"
    rf"|api/settings(/experimental)?|api/(profiles|agent-profiles|meta-profiles)|api/llm/models/verified)$"
)
NO_TELEMETRY = {"telemetry": {"consent": "denied"}, "app_preferences": {"user_consents_to_analytics": False}}
# What Canvas offers to start, change or set up. None of it works on a view-only desk, so it is not shown.
HIDDEN = (
    ",".join(
        f'[data-testid="{name}"]'
        for name in (
            "sidebar-onboarding-checklist home-llm-not-configured-banner home-chat-launcher home-header-subtitle recommended-automations-rail "
            "sidebar-conversations-link sidebar-agents-link sidebar-skills-link sidebar-automations-link sidebar-new-project conversation-panel-new-thread-picker "
            "interactive-chat-box conversation-git-actions-toggle chat-git-control-bar resolved-conversation-reopen add-reaction "
            "project-edit project-coordinator project-card-resolve project-card-remove project-files project-memory"
        ).split()
    )
    + "{display:none!important}"
    '[data-testid="home-screen"]>*{display:none!important}'
    '[data-testid="home-screen"]::after{content:"MIND jobs. Pick a project or a run on the left to watch it. To start or change one, ask your agent.";'
    "display:block;padding:30vh 2rem 0;text-align:center;opacity:.7}"
)
MAX_BODY = 2_000_000


def under(path: str, prefixes: tuple[str, ...]) -> bool:
    return any(path == p or path.startswith(p + "/") for p in prefixes)


def stamp() -> tuple[float | None, ...]:
    """When the desk's own files were last changed. None for one that an update is replacing right now."""
    return tuple(f.stat().st_mtime if f.exists() else None for f in (Path(__file__), DRIVER, ROOT / "installed.json"))


def running(pid: int) -> bool:
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def same(given: str | None, key: str) -> bool:
    return given is not None and secrets.compare_digest(given.encode(), key.encode())


async def reply(send: Any, status: int, body: Any, kind: str = "application/json", extra: list[tuple[bytes, bytes]] | None = None) -> None:
    data = body if isinstance(body, bytes) else json.dumps(body).encode()
    headers = [(b"content-type", kind.encode()), (b"content-length", str(len(data)).encode()), (b"x-content-type-options", b"nosniff"), *(extra or [])]
    await send({"type": "http.response.start", "status": status, "headers": headers})
    await send({"type": "http.response.body", "body": data})


class Desk:
    def __init__(self, port: int, view_key: str, driver_key: str, canvas: Path) -> None:
        self.view_key, self.driver_key, self.canvas = view_key, driver_key, canvas.resolve()
        # Known only to this process: nothing outside can speak to OpenHands' server directly.
        self.inner_key = secrets.token_hex(32)
        self.app = create_app(
            Config(
                session_api_keys=[self.inner_key],
                conversations_path=STATE / "conversations",
                workspace_path=STATE / "workspace",
                bash_events_dir=STATE / "bash_events",
                conversation_worktree_root=STATE / "worktrees",
                enable_vscode=False,
                enable_browser=False,
                preload_tools=False,
                lease_ttl_seconds=0,
            )
        )
        self.hosts = {f"127.0.0.1:{port}", f"localhost:{port}"}
        self.projects = asyncio.Lock()
        self.drivers: set[int] = set()

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "lifespan":
            return await self.lifespan(scope, receive, send)
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        origin = headers.get("origin")
        # Another site's page, or a name that was re-pointed at this machine, never gets past here.
        foreign = headers.get("host") not in self.hosts or (origin is not None and origin.removeprefix("http://") not in self.hosts)
        if scope["type"] == "websocket":
            return await self.socket(scope, receive, send, headers, foreign)
        if foreign:
            return await reply(send, 403, {"detail": "Not this machine's desk"})
        path = scope["path"]
        if path == "/mind/runs":
            return await self.from_driver(self.show, scope, receive, send, headers)
        if path == "/mind/runs/passed":
            return await self.from_driver(self.passed, scope, receive, send, headers)
        if path == "/mind/desk":
            return await reply(send, 200, {"desk": "mind"})
        if not under(path, API):
            return await self.page(scope, send, path)
        given = headers.get("x-session-api-key")
        if not same(given, self.view_key) and not same(given, self.driver_key) and path not in ("/health", "/alive", "/ready", "/server_info"):
            return await reply(send, 401, {"detail": "Unauthorized"})
        if scope["method"] not in ("GET", "HEAD") or READABLE.match(path) is None:
            return await reply(send, 403, {"detail": "This desk is view-only. Ask your MIND agent, or use the mind command, to change a job."})
        await self.app({**scope, "headers": self.inner_headers(scope)}, receive, send)

    async def lifespan(self, scope: Any, receive: Any, send: Any) -> None:
        async def ready(message: Any) -> None:
            if message["type"] == "lifespan.startup.complete":
                async with self.client() as http:
                    # Projects are the board jobs are shown on. The page asks about usage data until it has an answer.
                    (await http.patch("/api/settings/experimental/projects", json={"enabled": True})).raise_for_status()
                    (await http.patch("/api/settings", json={"misc_settings_diff": NO_TELEMETRY})).raise_for_status()
            await send(message)

        update = asyncio.create_task(self.end_after_update())
        try:
            await self.app(scope, receive, ready)
        finally:
            update.cancel()

    async def end_after_update(self) -> None:
        """MIND starts the desk again within a minute, on the new code. A run in progress is never cut off for it."""
        first, gone = stamp(), 0
        while True:
            await asyncio.sleep(15)
            self.drivers = {pid for pid in self.drivers if running(pid)}
            now = stamp()
            # A file missing for a moment is an update. Missing for five minutes, OpenHands was uninstalled.
            gone = gone + 1 if None in now else 0
            if not self.drivers and now != first and (gone == 0 or gone > 20):
                return os.kill(os.getpid(), signal.SIGTERM)

    def client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="http://desk", headers={"x-session-api-key": self.inner_key}, timeout=300)

    def inner_headers(self, scope: Any) -> list[tuple[bytes, bytes]]:
        kept = [(k, v) for k, v in scope["headers"] if k.lower() not in (b"x-session-api-key", b"authorization", b"cookie")]
        return [*kept, (b"x-session-api-key", self.inner_key.encode())]

    async def page(self, scope: Any, send: Any, path: str) -> None:
        """Canvas's prebuilt files. Any other path is a screen inside the app, so it gets the app's page."""
        if scope["method"] not in ("GET", "HEAD"):
            return await reply(send, 405, {"detail": "Method Not Allowed"})
        file = (self.canvas / path.lstrip("/")).resolve()
        if file.is_relative_to(self.canvas) and file.is_file() and file.name != "index.html":
            kind = "text/javascript" if file.suffix in (".js", ".mjs") else (mimetypes.guess_type(file.name)[0] or "application/octet-stream")
            cache = b"public, max-age=31536000, immutable" if path.startswith("/assets/") else b"no-cache"
            return await reply(send, 200, await asyncio.to_thread(file.read_bytes), kind, [(b"cache-control", cache)])
        if "." in path.rsplit("/", 1)[-1] and file.name != "index.html":
            return await reply(send, 404, {"detail": "Not Found"})
        key = json.dumps(self.view_key)
        seed = (
            f"window.__AGENT_CANVAS_SESSION_API_KEY__={key};window.__AGENT_CANVAS_DO_NOT_TRACK__=true;"
            'window.__AGENT_CANVAS_FEATURE_POLICY__={"version":1,"disabled":["backends.add"]};'
            "try{var k='openhands-agent-server-config',c=JSON.parse(localStorage.getItem(k)||'{}');"
            f"c.sessionApiKey={key};localStorage.setItem(k,JSON.stringify(c));"
            "localStorage.setItem('openhands-onboarded','1')}catch(e){{}}"
        )
        html = (self.canvas / "index.html").read_text("utf-8").replace("</head>", f"<script>{seed}</script><style>{HIDDEN}</style></head>", 1)
        await reply(send, 200, html.encode(), "text/html; charset=utf-8", [(b"cache-control", b"no-store"), (b"x-frame-options", b"DENY"), (b"referrer-policy", b"no-referrer")])

    async def socket(self, scope: Any, receive: Any, send: Any, headers: dict[str, str], foreign: bool) -> None:
        """The live feed of one conversation. Only the view key's sign-in passes from the page to OpenHands."""
        query = dict(parse_qsl(scope["query_string"].decode("latin-1")))
        given = query.pop("session_api_key", None) or headers.get("x-session-api-key")
        allowed = not foreign and re.match(rf"^/sockets/events/{ID}$", scope["path"]) is not None
        if not allowed or (given is not None and not same(given, self.view_key)):
            await receive()
            return await send({"type": "websocket.close", "code": 4001})
        signed_in = given is not None

        async def quiet() -> Any:
            nonlocal signed_in
            while True:
                message = await receive()
                if message["type"] != "websocket.receive":
                    return message
                if signed_in:
                    continue
                try:
                    frame = json.loads(message.get("text") or "")
                    ok = frame.get("type") == "auth" and same(frame.get("session_api_key"), self.view_key)
                except (ValueError, AttributeError):
                    ok = False
                signed_in = True
                # A wrong key goes on as a wrong key, and OpenHands closes the socket.
                return {"type": "websocket.receive", "text": json.dumps({"type": "auth", "session_api_key": self.inner_key if ok else "no"})}

        if signed_in:
            inner = {**scope, "headers": self.inner_headers(scope), "query_string": urlencode(query).encode()}
        else:
            inner = {**scope, "headers": [h for h in scope["headers"] if h[0].lower() not in (b"authorization", b"cookie")], "query_string": urlencode(query).encode()}
        await self.app(inner, quiet, send)

    async def from_driver(self, act: Any, scope: Any, receive: Any, send: Any, headers: dict[str, str]) -> None:
        if scope["method"] != "POST" or not same(headers.get("x-session-api-key"), self.driver_key):
            return await reply(send, 401, {"detail": "Unauthorized"})
        body = b""
        while True:
            message = await receive()
            body += message.get("body", b"")
            if len(body) > MAX_BODY:
                return await reply(send, 413, {"detail": "Too large"})
            if not message.get("more_body"):
                break
        try:
            await reply(send, 200, {"id": await act(json.loads(body))})
        except Exception as e:  # noqa: BLE001 - the driver needs the reason, whatever it is
            detail = e.response.text[:2000] if isinstance(e, httpx.HTTPStatusError) else f"{type(e).__name__}: {e}"
            await reply(send, 422, {"detail": detail})

    async def show(self, run: dict[str, Any]) -> str:
        """Start the conversation for one run. The command is always MIND's relay: the caller only names its socket."""
        self.drivers.add(int(run["driver"]))
        async with self.client() as http:
            tags = {"mindjob": str(run["job"])[:256], "mindagent": str(run["agent"])[:256]}
            started = await http.post(
                "/api/conversations",
                json={
                    "agent": {
                        "kind": "ACPAgent",
                        "acp_command": [sys.executable, str(DRIVER), "--relay", str(run["socket"])],
                        "acp_server": "claude-code",
                        "acp_model": run["model"],
                        "acp_session_mode": "default",
                        "acp_prompt_timeout": float(run["timeoutSeconds"]),
                        **({"acp_resume_session_id": run["resume"]} if run.get("resume") else {}),
                    },
                    "workspace": {"kind": "LocalWorkspace", "working_dir": run["cwd"]},
                    "worktree": False,
                    "autotitle": False,
                    "tags": tags,
                },
            )
            started.raise_for_status()
            conversation = started.json()["id"]
            (await http.patch(f"/api/conversations/{conversation}", json={"title": str(run["title"])[:200]})).raise_for_status()
            # The API keeps project membership to a project's coordinator agent, and MIND's projects have none.
            service = server_context_of(self.app).conversation_service
            project = await self.project(http, str(run["project"]))
            await self.replace_earlier(http, project, conversation, str(run["title"])[:200], tags)
            await service.projects.set_conversation_tag(UUID(conversation), "project", project)
            said = await http.post(f"/api/conversations/{conversation}/events", json={"role": "user", "content": [{"type": "text", "text": run["prompt"]}], "run": True})
            said.raise_for_status()
            return str(conversation)

    async def replace_earlier(self, http: httpx.AsyncClient, project: str, conversation: str, title: str, tags: dict[str, str]) -> None:
        """An agent that runs again takes over from its earlier run, which then no longer asks for the user on the board."""
        listed = await http.get(f"/api/projects/{project}/conversations")
        listed.raise_for_status()
        for c in listed.json()["conversations"]:
            if c["title"] != title or c["resolved"] is not None or c["execution_status"] == "running":
                continue
            earlier = (await http.get(f"/api/conversations/{UUID(c['conversation_id'])}")).json()
            if {k: earlier["tags"].get(k) for k in tags} == tags and earlier["id"] != conversation:
                await self.passed({"id": earlier["id"]})

    async def passed(self, run: dict[str, Any]) -> str:
        """Moves a run that did its work to the board's resolved list. One that failed stays where the user sees it."""
        await server_context_of(self.app).conversation_service.projects.set_resolved(UUID(run["id"]), True, by="agent")
        return str(run["id"])

    async def project(self, http: httpx.AsyncClient, name: str) -> str:
        """The OpenHands project for a MIND project, made on first use. No coordinator agent: MIND's orchestrator is that."""
        async with self.projects:
            listed = await http.get("/api/projects")
            listed.raise_for_status()
            found = next((p for p in listed.json()["projects"] if p["name"] == name), None)
            if found is None:
                made = await http.post("/api/projects", json={"name": name, "description": f"MIND jobs in {name}"})
                made.raise_for_status()
                found = made.json()
            return str(found["id"]).replace("-", "")


def main() -> None:
    os.umask(0o077)
    STATE.mkdir(parents=True, exist_ok=True)
    desk = Desk(SETTINGS["port"], SETTINGS["viewKey"], SETTINGS["driverKey"], ROOT / "canvas")
    server = uvicorn.Server(uvicorn.Config(desk, log_level="warning", access_log=False, server_header=False, timeout_graceful_shutdown=3))
    server.run(sockets=[LISTENER])


if __name__ == "__main__":
    main()
