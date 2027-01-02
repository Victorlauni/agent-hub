#!/usr/bin/env node
/**
 * Minimal zero-dependency MCP stdio server wrapping pi-session.mjs.
 * Lets any MCP client (Antigravity, Claude, Cursor, etc.) open, drive, steer,
 * inspect, audit, and close local Pi (qwen3.5-code:9b) coding sessions.
 */
import {
  runTurn,
  openDaemon,
  callDaemon,
  getHistory,
  auditSession,
} from "./pi-session.mjs";

const TOOLS = [
  {
    name: "pi_run_turn",
    description: "Run one turn on a persistent, resumable local Pi (qwen3.5-code:9b) coding session. Re-use sessionId for multi-turn conversation; human can also attach via 'pi-local --session <id>'.",
    inputSchema: {
      type: "object",
      required: ["sessionId", "cwd", "prompt"],
      properties: {
        sessionId: { type: "string", description: "Session ID (letters, numbers, ., _, -)" },
        cwd: { type: "string", description: "Working directory for the coding session" },
        prompt: { type: "string", description: "Prompt or slash template (e.g. '/step ...') to send" },
        model: { type: "string", description: "Optional model override (defaults to ollama/qwen3.5-code:9b)" },
        thinking: { type: "string", enum: ["off", "medium"], description: "Optional thinking level override" },
        timeoutSec: { type: "number", description: "Timeout in seconds (default 180)" },
      },
    },
  },
  {
    name: "pi_open_session",
    description: "Open a persistent live RPC daemon for an interactive local Pi session (supports mid-turn steer and dialog replies).",
    inputSchema: {
      type: "object",
      required: ["sessionId", "cwd"],
      properties: {
        sessionId: { type: "string" },
        cwd: { type: "string" },
        model: { type: "string" },
        thinking: { type: "string", enum: ["off", "medium"] },
      },
    },
  },
  {
    name: "pi_send_message",
    description: "Send a prompt to an open live Pi RPC daemon session.",
    inputSchema: {
      type: "object",
      required: ["sessionId", "message"],
      properties: {
        sessionId: { type: "string" },
        message: { type: "string" },
        wait: { type: "boolean", description: "Wait for agent_settled (default true)" },
        timeoutSec: { type: "number" },
      },
    },
  },
  {
    name: "pi_steer_session",
    description: "Steer/redirect a currently running live Pi RPC session mid-turn.",
    inputSchema: {
      type: "object",
      required: ["sessionId", "message"],
      properties: {
        sessionId: { type: "string" },
        message: { type: "string" },
      },
    },
  },
  {
    name: "pi_session_state",
    description: "Inspect live state and pending UI confirmation dialogs of an open Pi RPC session.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: { sessionId: { type: "string" } },
    },
  },
  {
    name: "pi_session_history",
    description: "Read recent user/assistant turns from a persisted local Pi session.",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string" },
        last: { type: "number", description: "Number of recent messages (default 10)" },
      },
    },
  },
  {
    name: "pi_audit_session",
    description: "Run the automated measurement & safety audit (context tokens, guardrail blocks, git identity integrity, junk files, verification discipline, GPU VRAM <=90%).",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: {
        sessionId: { type: "string" },
        cwd: { type: "string" },
      },
    },
  },
  {
    name: "pi_close_session",
    description: "Gracefully close a live Pi RPC daemon session (persisted JSONL remains resumable).",
    inputSchema: {
      type: "object",
      required: ["sessionId"],
      properties: { sessionId: { type: "string" } },
    },
  },
];

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + "\n", "utf8");
}

async function handleToolCall(name, args = {}) {
  switch (name) {
    case "pi_run_turn":
      return await runTurn({
        sessionId: args.sessionId,
        cwd: args.cwd,
        prompt: args.prompt,
        model: args.model,
        thinking: args.thinking,
        timeoutSec: args.timeoutSec ?? 180,
      });
    case "pi_open_session":
      return await openDaemon(args);
    case "pi_send_message":
      return await callDaemon(args.sessionId, "POST", "/prompt", {
        message: args.message,
        wait: args.wait !== false,
        timeoutMs: (args.timeoutSec ?? 180) * 1000,
      });
    case "pi_steer_session":
      return await callDaemon(args.sessionId, "POST", "/steer", { message: args.message });
    case "pi_session_state":
      return await callDaemon(args.sessionId, "GET", "/state");
    case "pi_session_history":
      return getHistory(args.sessionId, args.last ?? 10) ?? { error: "Session not found" };
    case "pi_audit_session":
      return auditSession(args.sessionId, args.cwd);
    case "pi_close_session":
      return await callDaemon(args.sessionId, "POST", "/close", {});
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(req) {
  const { id, method, params } = req;
  if (method === "initialize") {
    return send({
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "pi-local-session", version: "1.0.0" },
      },
    });
  }
  if (method === "notifications/initialized") return;
  if (method === "tools/list") {
    return send({ jsonrpc: "2.0", id, result: { tools: TOOLS } });
  }
  if (method === "tools/call") {
    try {
      const data = await handleToolCall(params?.name, params?.arguments);
      return send({
        jsonrpc: "2.0",
        id,
        result: { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] },
      });
    } catch (err) {
      return send({
        jsonrpc: "2.0",
        id,
        result: {
          isError: true,
          content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }],
        },
      });
    }
  }
  if (id !== undefined) {
    send({ jsonrpc: "2.0", id, error: { code: -32601, message: `Method not found: ${method}` } });
  }
}

let buf = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  buf = Buffer.concat([buf, chunk]);
  let idx;
  while ((idx = buf.indexOf(0x0a)) !== -1) {
    let line = buf.subarray(0, idx).toString("utf8");
    buf = buf.subarray(idx + 1);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (!line.trim()) continue;
    try {
      const req = JSON.parse(line);
      handleRequest(req).catch((err) => {
        if (req.id !== undefined) {
          send({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: String(err) } });
        }
      });
    } catch {}
  }
});
