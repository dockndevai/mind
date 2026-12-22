"""Runs one MIND agent through the OpenHands SDK. Started by the `openhands` runner (src/runners/openhands.ts).

OpenHands hands the coding to Claude Code over the Agent Client Protocol (its ACPAgent), so the run uses the Claude
Code login on this machine and needs no model API key. Stock ACPAgent starts Claude Code in bypassPermissions mode and
approves every permission request. A MIND job must not run like that, so this driver changes three things:

- the session is created (and resumed) with the job's own Claude Code options: tools, allow and deny rules, spending
  cap, sandbox settings and the job directory;
- the session mode is `default`, so anything the allow rules do not cover becomes a permission request;
- every permission request is refused and recorded, which is what `--permission-mode dontAsk` does in the Claude runner.

Usage: driver.py <spec.json>. The log is stdout: one JSON object per line, ending with a `result` line in the shape
Claude Code's stream-json uses, so the harness reads both runners' logs the same way.
"""

import json
import os
import sys
import time
from typing import Any

os.environ.setdefault("OPENHANDS_SUPPRESS_BANNER", "1")

from acp.schema import AllowedOutcome, DeniedOutcome, RequestPermissionResponse  # noqa: E402
from openhands.sdk import Conversation  # noqa: E402
from openhands.sdk.agent import ACPAgent  # noqa: E402
from openhands.sdk.agent import acp_agent as acp  # noqa: E402

# The Claude Code ACP adapter. MIND_OPENHANDS_ACP_COMMAND (a JSON list) replaces it, to pin a version or run offline.
ACP_COMMAND = json.loads(os.environ.get("MIND_OPENHANDS_ACP_COMMAND") or '["npx", "-y", "@agentclientprotocol/claude-agent-acp"]')


def emit(line: dict[str, Any]) -> None:
    print(json.dumps(line, default=str), flush=True)


def claude_options(spec: dict[str, Any]) -> dict[str, Any]:
    """The Claude Code options for this job, as the ACP adapter takes them in `_meta.claudeCode.options`."""
    options: dict[str, Any] = {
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


def with_options(meta: dict[str, Any], options: dict[str, Any]) -> dict[str, Any]:
    claude = dict(meta.get("claudeCode") or {})
    claude["options"] = {**(claude.get("options") or {}), **options}
    # Claude Code's own result message: its real cost and turn count, where OpenHands only estimates from tokens.
    claude["emitRawSDKMessages"] = [{"type": "result"}]
    return {**meta, "claudeCode": claude}


def confine(options: dict[str, Any], denials: list[dict[str, Any]], results: list[dict[str, Any]]) -> None:
    """Make every ACP session OpenHands opens in this process carry `options`, and refuse what they do not allow."""
    connection = acp._ACPClientConnection
    new_session, load_session = connection.new_session, connection.load_session

    async def new(self: Any, cwd: str, additional_directories: Any = None, mcp_servers: Any = None, **meta: Any) -> Any:
        return await new_session(self, cwd, additional_directories, mcp_servers, **with_options(meta, options))

    async def load(self: Any, *args: Any, **kwargs: Any) -> Any:
        named = {k: kwargs.pop(k) for k in ("cwd", "session_id", "mcp_servers", "additional_directories") if k in kwargs}
        return await load_session(self, *args, **named, **with_options(kwargs, options))

    async def refuse(self: Any, session_id: str, tool_call: Any, options: list[Any], **_: Any) -> Any:
        raw = getattr(tool_call, "raw_input", None)
        meta = (getattr(tool_call, "field_meta", None) or {}).get("claudeCode") or {}
        denials.append({"tool_name": meta.get("toolName") or getattr(tool_call, "title", None) or "tool", "tool_input": raw if isinstance(raw, dict) else {}})
        rejecting = [o for o in options if str(o.kind).startswith("reject")]
        if rejecting:
            return RequestPermissionResponse(outcome=AllowedOutcome(outcome="selected", option_id=rejecting[0].option_id))
        return RequestPermissionResponse(outcome=DeniedOutcome(outcome="cancelled"))

    async def note(self: Any, method: str, params: dict[str, Any]) -> None:
        message = params.get("message") if isinstance(params.get("message"), dict) else params
        if method.endswith("sdkMessage") and isinstance(message, dict) and message.get("type") == "result":
            results.append(message)

    acp._OpenHandsACPBridge.ext_notification = note  # type: ignore[method-assign]
    connection.new_session = new  # type: ignore[method-assign]
    connection.load_session = load  # type: ignore[method-assign]
    acp._OpenHandsACPBridge.request_permission = refuse  # type: ignore[method-assign]


def usage_of(conversation: Any) -> dict[str, Any]:
    cost, fresh, cached, out, model = 0.0, 0, 0, 0, None
    for metrics in conversation.conversation_stats.usage_to_metrics.values():
        cost += metrics.accumulated_cost or 0.0
        model = model or metrics.model_name
        tokens = metrics.accumulated_token_usage
        if tokens is not None:
            fresh += tokens.prompt_tokens or 0
            cached += (tokens.cache_read_tokens or 0) + (tokens.cache_write_tokens or 0)
            out += tokens.completion_tokens or 0
    return {"cost": cost, "model": model, "usage": {"input_tokens": fresh, "cache_read_input_tokens": cached, "output_tokens": out}}


def main() -> int:
    with open(sys.argv[1], encoding="utf-8") as f:
        spec = json.load(f)
    resume: str | None = None
    if spec["resume"] and os.path.exists(spec["sessionFile"]):
        with open(spec["sessionFile"], encoding="utf-8") as f:
            resume = f.read().strip() or None
    # A continuation only makes sense to a session that remembers the work. Without one, start over on the whole prompt.
    with open(spec["promptFile"], encoding="utf-8") as f:
        prompt = (spec.get("continuation") if resume else None) or f.read()

    denials: list[dict[str, Any]] = []
    results: list[dict[str, Any]] = []
    confine(claude_options(spec), denials, results)
    agent = ACPAgent(acp_command=ACP_COMMAND, acp_model=spec["model"], acp_session_mode="default", acp_resume_session_id=resume)
    turns = 0

    def on_event(event: Any) -> None:
        nonlocal turns
        kind, text = type(event).__name__, str(event)
        # Claude Code's own turn count does not cross ACP. A finished tool call is the nearest thing to a turn.
        if kind == "ACPToolCallEvent" and "[pending]" not in text and "[in_progress]" not in text:
            turns += 1
        emit({"type": "event", "kind": kind, "text": text[:2000]})

    conversation = Conversation(
        agent=agent, workspace=spec["cwd"], persistence_dir=spec["stateDir"], callbacks=[on_event], max_budget_per_run=spec["maxBudgetUsd"], visualizer=None
    )
    emit({"type": "system", "subtype": "init", "model": spec["model"], "runner": "openhands", "resumed": resume is not None})
    started, error = time.time(), None
    try:
        conversation.send_message(prompt)
        conversation.run()
    except Exception as e:  # noqa: BLE001 - every failure must still end in a result line
        error = f"{type(e).__name__}: {e}"

    session = conversation.state.agent_state.get("acp_session_id")
    if isinstance(session, str) and session:
        with open(spec["sessionFile"], "w", encoding="utf-8") as f:
            f.write(session + "\n")
    used = usage_of(conversation)
    own = results[-1] if results else {}
    if isinstance(own.get("total_cost_usd"), (int, float)):
        used["cost"] = own["total_cost_usd"]
    if isinstance(own.get("usage"), dict):
        used["usage"] = own["usage"]
    if isinstance(own.get("num_turns"), int):
        turns = own["num_turns"]
    budget_hit = own.get("subtype") == "error_max_budget_usd" or used["cost"] >= spec["maxBudgetUsd"] or (error is not None and "budget" in error.lower())
    emit(
        {
            "type": "result",
            "subtype": "error_max_budget_usd" if budget_hit else ("error" if error else "success"),
            "is_error": error is not None or budget_hit,
            "total_cost_usd": used["cost"],
            "usage": used["usage"],
            "num_turns": turns,
            "permission_denials": denials,
            "duration_ms": round((time.time() - started) * 1000),
            "cost_source": "claude-code" if "total_cost_usd" in own else "openhands-estimate",
            **({"error": error} if error else {}),
        }
    )
    conversation.close()
    return 1 if error or budget_hit else 0


if __name__ == "__main__":
    sys.exit(main())
