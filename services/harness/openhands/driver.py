"""Runs one MIND agent through OpenHands. Started by the `openhands` runner (src/runners/openhands.ts).

OpenHands hands the coding to Claude Code over the Agent Client Protocol (its ACPAgent), so the run uses the Claude Code
login on this machine and needs no model API key. Stock OpenHands starts Claude Code in bypassPermissions mode and
approves every permission request. A MIND job must not run like that, so Claude Code is not OpenHands' child here:

    OpenHands --stdio--> relay (`driver.py --relay <socket>`) --socket--> this driver --stdio--> Claude Code

The driver owns Claude Code: its environment, its process group (so a stop or a timeout ends it) and the wire. On the
wire it does what `claude -p --permission-mode dontAsk` does for the Claude runner:

- a session is created or resumed with the job's own options: tools, allow and deny rules, spending cap, sandbox
  settings and job directory. OpenHands' own options for it are dropped;
- the session mode stays `default`, so anything the allow rules do not cover becomes a permission request;
- every permission request is refused and recorded. OpenHands never sees it.

The conversation itself runs on the OpenHands desk (desk.py), where the user can watch it. When the desk cannot be
reached it runs inside this process instead: a job must not wait for a screen.

Usage: driver.py <spec.json>. The log is stdout: one JSON object per line, ending with a `result` line in the shape
Claude Code's stream-json uses, so the harness reads both runners' logs the same way.
"""

import asyncio
import contextlib
import json
import os
import shutil
import signal
import sys
import tempfile
import time
import urllib.error
import urllib.request
from typing import Any

LINE_LIMIT = 64 * 1024 * 1024
START_TIMEOUT = 180
TERMINAL = ("finished", "error", "stuck")


def emit(line: dict[str, Any]) -> None:
    """One line, without spaces after `:` and `,`, as Claude Code writes them: the harness finds the lines it reads by that."""
    print(json.dumps(line, default=str, separators=(",", ":")), flush=True)


def claude_options(spec: dict[str, Any]) -> dict[str, Any]:
    """The Claude Code options for this job, as the ACP adapter takes them in `_meta.claudeCode.options`."""
    options: dict[str, Any] = {
        "model": spec["model"],
        "tools": spec["tools"],
        "allowedTools": spec["allow"],
        "disallowedTools": spec["deny"],
        "maxBudgetUsd": spec["maxBudgetUsd"],
        "additionalDirectories": [spec["jobDir"]],
        # Removes bypassPermissions from the session, so no later mode switch can bring it back.
        "allowDangerouslySkipPermissions": False,
        # Only MIND's rules apply: no user, project or local settings file can widen them.
        "settingSources": [],
        # As the Claude runner does: no user plugins, hooks or MCP servers. They are not the job's, and their tool
        # definitions alone cost about 100k tokens on every turn.
        "extraArgs": {"safe-mode": None},
    }
    if spec.get("sandbox") is not None:
        options["settings"] = spec["sandbox"]
    return options


class Wire:
    """Every ACP message between OpenHands and Claude Code passes through here."""

    def __init__(self, spec: dict[str, Any]) -> None:
        self.spec = spec
        self.denials: list[dict[str, Any]] = []
        self.result: dict[str, Any] = {}
        self.error: str | None = None
        self._opening: set[Any] = set()
        self._prompts: set[Any] = set()
        self._said = ""
        self._tools: dict[Any, str] = {}

    def from_openhands(self, message: dict[str, Any]) -> dict[str, Any]:
        method, params = message.get("method"), message.get("params") or {}
        if method in ("session/new", "session/load", "session/resume", "session/fork"):
            self._opening.add(message.get("id"))
            meta = {"claudeCode": {"options": claude_options(self.spec), "emitRawSDKMessages": [{"type": "result"}]}}
            kept = {k: params[k] for k in ("sessionId",) if k in params}
            return {**message, "params": {**kept, "cwd": self.spec["cwd"], "mcpServers": [], "_meta": meta}}
        if method == "session/set_mode":
            return {**message, "params": {**params, "modeId": "default"}}
        if method == "session/set_config_option" and params.get("configId") == "mode":
            return {**message, "params": {**params, "value": "default"}}
        if method == "session/prompt":
            self._prompts.add(message.get("id"))
            self.error = None
        return message

    def from_claude(self, message: dict[str, Any]) -> tuple[dict[str, Any] | None, dict[str, Any] | None]:
        """What goes on to OpenHands, and what goes back to Claude Code."""
        method, params = message.get("method"), message.get("params") or {}
        if method == "session/request_permission":
            return None, {"jsonrpc": "2.0", "id": message.get("id"), "result": {"outcome": self.refuse(params)}}
        if method is not None:
            if method.endswith("sdkMessage"):
                own = params.get("message") if isinstance(params.get("message"), dict) else params
                if own.get("type") == "result":
                    self.result = own
                return None, None
            # A resumed session first plays back what was said before. That is in the earlier run's log.
            if method == "session/update" and self._prompts:
                self.log_update(params.get("update") or {})
            return message, None
        if message.get("id") in self._opening:
            self._opening.discard(message.get("id"))
            session = (message.get("result") or {}).get("sessionId")
            if isinstance(session, str) and session:
                with open(self.spec["sessionFile"], "w", encoding="utf-8") as f:
                    f.write(session + "\n")
        if message.get("id") in self._prompts:
            self._prompts.discard(message.get("id"))
            self.flush()
        failed = message.get("error")
        if isinstance(failed, dict):
            data = failed.get("data")
            self.error = f"{failed.get('message') or 'Claude Code refused a request'}{'' if data is None else f': {json.dumps(data, default=str)[:1000]}'}"
        return message, None

    def refuse(self, params: dict[str, Any]) -> dict[str, Any]:
        call = params.get("toolCall") or {}
        meta = (call.get("_meta") or {}).get("claudeCode") or {}
        raw = call.get("rawInput")
        self.denials.append({"tool_name": meta.get("toolName") or self._tools.get(call.get("toolCallId")) or call.get("title") or "tool", "tool_input": raw if isinstance(raw, dict) else {}})
        rejecting = [o for o in params.get("options") or [] if str(o.get("kind")).startswith("reject")]
        return {"outcome": "selected", "optionId": rejecting[0]["optionId"]} if rejecting else {"outcome": "cancelled"}

    def log_update(self, update: dict[str, Any]) -> None:
        kind = update.get("sessionUpdate")
        name = ((update.get("_meta") or {}).get("claudeCode") or {}).get("toolName")
        if isinstance(name, str):
            self._tools[update.get("toolCallId")] = name
        if kind == "agent_message_chunk":
            self._said += str((update.get("content") or {}).get("text") or "")
            return
        self.flush()
        if kind == "tool_call" or (kind == "tool_call_update" and update.get("status") in ("completed", "failed")):
            emit({"type": "event", "kind": kind, "status": update.get("status"), "text": str(update.get("title") or update.get("toolCallId") or "")[:2000]})

    def flush(self) -> None:
        if self._said.strip():
            emit({"type": "event", "kind": "message", "text": self._said[:8000]})
        self._said = ""


class Claude:
    """Claude Code's ACP adapter with the Claude Code it ships with, on the user's own login. Started for each relay that connects and spoken to through the wire."""

    def __init__(self, wire: Wire, command: list[str]) -> None:
        self.wire, self.command = wire, command
        self.connected, self.gone = asyncio.Event(), asyncio.Event()

    async def serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        env = {k: v for k, v in os.environ.items() if k != "CLAUDECODE"}
        # No new session: it stays in this driver's process group, which the harness signals to stop a run.
        adapter = await asyncio.create_subprocess_exec(*self.command, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, stderr=sys.stderr, env=env, cwd=self.wire.spec["cwd"], limit=LINE_LIMIT)
        assert adapter.stdin and adapter.stdout
        self.gone.clear()
        self.connected.set()

        async def outward() -> None:
            async for line in reader:
                adapter.stdin.write(encode(self.wire.from_openhands(json.loads(line))))
                await adapter.stdin.drain()

        async def inward() -> None:
            async for line in adapter.stdout:
                try:
                    message = json.loads(line)
                except ValueError:
                    continue
                if not isinstance(message, dict):
                    continue
                onward, back = self.wire.from_claude(message)
                if onward is not None:
                    writer.write(encode(onward))
                    await writer.drain()
                if back is not None:
                    adapter.stdin.write(encode(back))
                    await adapter.stdin.drain()

        pumps = [asyncio.create_task(outward()), asyncio.create_task(inward())]
        try:
            done, _ = await asyncio.wait(pumps, return_when=asyncio.FIRST_COMPLETED)
            for pump in done:
                if pump.exception() is not None:
                    self.wire.error = f"{type(pump.exception()).__name__}: {pump.exception()}"
        finally:
            for pump in pumps:
                pump.cancel()
            if adapter.returncode is None:
                adapter.terminate()
            writer.close()
            self.gone.set()


def encode(message: dict[str, Any]) -> bytes:
    return json.dumps(message, separators=(",", ":")).encode() + b"\n"


async def relay(path: str) -> None:
    """Joins this process's stdin and stdout to the driver's socket. All OpenHands ever starts."""
    reader, writer = await asyncio.open_unix_connection(path, limit=LINE_LIMIT)
    loop = asyncio.get_running_loop()
    stdin = asyncio.StreamReader(limit=LINE_LIMIT)
    await loop.connect_read_pipe(lambda: asyncio.StreamReaderProtocol(stdin), sys.stdin)

    async def up() -> None:
        while data := await stdin.read(65536):
            writer.write(data)
            await writer.drain()

    async def down() -> None:
        while data := await reader.read(65536):
            await loop.run_in_executor(None, lambda: (sys.stdout.buffer.write(data), sys.stdout.buffer.flush()))

    await asyncio.wait([asyncio.create_task(up()), asyncio.create_task(down())], return_when=asyncio.FIRST_COMPLETED)


class DeskUnreachable(Exception):
    pass


def ask_desk(desk: dict[str, Any], method: str, path: str, body: dict[str, Any] | None = None, timeout: float = 30) -> Any:
    request = urllib.request.Request(
        f"http://127.0.0.1:{desk['port']}{path}",
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"content-type": "application/json", "x-session-api-key": desk["driverKey"]},
    )
    # No proxy: the desk is on this machine.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with opener.open(request, timeout=timeout) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"the OpenHands desk answered {e.code}: {e.read().decode(errors='replace')[:1000]}") from e
    except (urllib.error.URLError, OSError) as e:
        raise DeskUnreachable(str(e)) from e


async def on_desk(spec: dict[str, Any], prompt: str, resume: str | None, socket: str, claude: Claude) -> None:
    """Run the conversation on the desk, and wait for OpenHands to say it ended."""
    with open(spec["deskFile"], encoding="utf-8") as f:
        desk = json.load(f)
    # A desk that was just started needs some seconds. Nothing has started yet, so trying again is safe.
    for wait in (1, 2, 3, 4, 5, 5, 0):
        try:
            await asyncio.to_thread(ask_desk, desk, "GET", "/mind/desk", None, 20)
            break
        except DeskUnreachable:
            if wait == 0:
                raise
            await asyncio.sleep(wait)
    run = {k: spec[k] for k in ("job", "agent", "project", "title", "cwd", "model", "timeoutSeconds")}
    opened = await asyncio.to_thread(ask_desk, desk, "POST", "/mind/runs", {**run, "prompt": prompt, "resume": resume, "socket": socket, "driver": os.getpid()}, START_TIMEOUT)
    url = f"http://127.0.0.1:{desk['port']}/conversations/{opened['id']}"
    emit({"type": "event", "kind": "desk", "text": url})
    with open(spec["viewFile"], "w", encoding="utf-8") as f:
        f.write(url + "\n")
    started, misses = time.time(), 0
    while True:
        await asyncio.sleep(1)
        try:
            status = (await asyncio.to_thread(ask_desk, desk, "GET", f"/api/conversations/{opened['id']}"))["execution_status"]
            misses = 0
        except DeskUnreachable:
            misses += 1
            status = None
            if misses > 5:
                raise RuntimeError("the OpenHands desk stopped while the agent was working") from None
        if status in TERMINAL:
            if status != "finished":
                claude.wire.error = claude.wire.error or f"OpenHands ended the conversation as {status}"
            elif not result_line(spec, claude.wire, claude.wire.error, 0)["is_error"]:
                try:
                    await asyncio.to_thread(ask_desk, desk, "POST", "/mind/runs/passed", {"id": opened["id"]})
                except (DeskUnreachable, RuntimeError) as e:
                    emit({"type": "event", "kind": "desk", "text": f"could not mark the run as done on the desk: {e}"})
            return
        if claude.gone.is_set():
            raise RuntimeError(claude.wire.error or "OpenHands closed the session while the agent was working")
        if not claude.connected.is_set() and time.time() - started > START_TIMEOUT:
            raise RuntimeError("OpenHands did not start the session")


def in_process(spec: dict[str, Any], prompt: str, resume: str | None, socket: str) -> None:
    """The same conversation without a desk, in this process."""
    os.environ.setdefault("OPENHANDS_SUPPRESS_BANNER", "1")
    from openhands.sdk import Conversation
    from openhands.sdk.agent import ACPAgent

    agent = ACPAgent(
        acp_command=[sys.executable, os.path.abspath(__file__), "--relay", socket],
        acp_server="claude-code",
        acp_model=spec["model"],
        acp_session_mode="default",
        acp_prompt_timeout=float(spec["timeoutSeconds"]),
        acp_resume_session_id=resume,
    )
    conversation = Conversation(agent=agent, workspace=spec["cwd"], persistence_dir=spec["stateDir"], visualizer=None)
    try:
        conversation.send_message(prompt)
        conversation.run()
    finally:
        conversation.close()


def result_line(spec: dict[str, Any], wire: Wire, error: str | None, seconds: float) -> dict[str, Any]:
    own = wire.result
    cost = own.get("total_cost_usd")
    budget_hit = own.get("subtype") == "error_max_budget_usd" or (isinstance(cost, (int, float)) and cost >= spec["maxBudgetUsd"])
    failed = error is not None or own.get("is_error") is True or not own
    return {
        "type": "result",
        "subtype": "error_max_budget_usd" if budget_hit else ("error" if failed else "success"),
        "is_error": failed or budget_hit,
        "total_cost_usd": cost if isinstance(cost, (int, float)) else 0,
        "usage": own.get("usage") if isinstance(own.get("usage"), dict) else {},
        "num_turns": own.get("num_turns") if isinstance(own.get("num_turns"), int) else 0,
        "permission_denials": wire.denials,
        "duration_ms": round(seconds * 1000),
        **({"error": error or str(own.get("result") or "Claude Code reported no result")[:2000]} if failed else {}),
    }


async def drive(spec: dict[str, Any]) -> int:
    resume: str | None = None
    if spec["resume"] and os.path.exists(spec["sessionFile"]):
        with open(spec["sessionFile"], encoding="utf-8") as f:
            resume = f.read().strip() or None
    # Neither may outlive the run it is from: a run stopped early would resume or point at the one before it.
    for stale in (spec["viewFile"], *(() if resume else (spec["sessionFile"],))):
        with contextlib.suppress(FileNotFoundError):
            os.unlink(stale)
    # A continuation only makes sense to a session that remembers the work. Without one, start over on the whole prompt.
    with open(spec["promptFile"], encoding="utf-8") as f:
        prompt = (spec.get("continuation") if resume else None) or f.read()

    wire = Wire(spec)
    claude = Claude(wire, spec["adapter"])
    emit({"type": "system", "subtype": "init", "model": spec["model"], "runner": "openhands", "resumed": resume is not None})
    started, error = time.time(), None
    # Only this user can open the directory, so only this user's processes can reach the session.
    folder = tempfile.mkdtemp(prefix="mind-oh-", dir="/tmp")
    socket = os.path.join(folder, "acp.sock")

    def stopped() -> None:
        shutil.rmtree(folder, ignore_errors=True)
        signal.signal(signal.SIGTERM, signal.SIG_DFL)
        os.kill(os.getpid(), signal.SIGTERM)

    asyncio.get_running_loop().add_signal_handler(signal.SIGTERM, stopped)
    server = await asyncio.start_unix_server(claude.serve, socket, limit=LINE_LIMIT)
    try:
        try:
            await on_desk(spec, prompt, resume, socket, claude)
        except (DeskUnreachable, FileNotFoundError) as e:
            emit({"type": "event", "kind": "desk", "text": f"not shown on the desk: {e}"})
            await asyncio.to_thread(in_process, spec, prompt, resume, socket)
    except Exception as e:  # noqa: BLE001 - every failure must still end in a result line
        error = f"{type(e).__name__}: {e}"
    finally:
        server.close()
        shutil.rmtree(folder, ignore_errors=True)
    line = result_line(spec, wire, error or wire.error, time.time() - started)
    emit(line)
    return 1 if line["is_error"] else 0


def main() -> int:
    if sys.argv[1] == "--relay":
        asyncio.run(relay(sys.argv[2]))
        # Not sys.exit: a thread still blocked on a closed pipe would hold the process.
        os._exit(0)
    with open(sys.argv[1], encoding="utf-8") as f:
        spec = json.load(f)
    code = asyncio.run(drive(spec))
    sys.stdout.flush()
    os._exit(code)


if __name__ == "__main__":
    main()
