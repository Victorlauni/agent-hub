#!/usr/bin/env node
/**
 * Persistent RPC daemon for a single interactive Pi local coding session.
 * Holds `pi --mode rpc` alive and exposes a local loopback HTTP JSON API
 * so CLI tools or MCP servers can send prompts, steer mid-turn, answer
 * extension UI dialogs, inspect state/events, and close cleanly.
 */
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn } from "node:child_process";

const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "local");
const RUNTIME_DIR = path.join(AGENT_DIR, "runtime");
const PI_LAUNCHER = path.join(os.homedir(), ".pi", "agent", "bin", "pi-launcher.js");

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    if (k.startsWith("--")) {
      const name = k.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        out[name] = true;
      } else {
        out[name] = next;
        i++;
      }
    }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
const sessionId = String(args.session || `sess-${Date.now().toString(36)}`);
const cwd = path.resolve(String(args.cwd || process.cwd()));
const model = args.model ? String(args.model) : undefined;
const thinking = args.thinking ? String(args.thinking) : undefined;

fs.mkdirSync(RUNTIME_DIR, { recursive: true });
const metaPath = path.join(RUNTIME_DIR, `${sessionId}.json`);
const token = crypto.randomBytes(16).toString("hex");

const piArgs = [PI_LAUNCHER, "--agent-dir", AGENT_DIR, "--mode", "rpc", "--session-id", sessionId];
if (model) piArgs.push("--model", model);
if (thinking) piArgs.push("--thinking", thinking);

const child = spawn(process.execPath, piArgs, {
  cwd,
  env: { ...process.env, PI_CODING_AGENT_DIR: AGENT_DIR, OLLAMA_NO_CLOUD: "1" },
  stdio: ["pipe", "pipe", "pipe"],
});

let reqCounter = 0;
const pendingResponses = new Map();
const pendingUiRequests = new Map();
const recentEvents = [];
const MAX_EVENTS = 400;
let stderrTail = "";
let settledWaiters = [];
let running = false;
let currentText = "";
let currentToolCalls = [];
let lastTurnSummary = null;

function pushEvent(rec) {
  recentEvents.push({ ts: new Date().toISOString(), ...rec });
  if (recentEvents.length > MAX_EVENTS) recentEvents.shift();
}

function sendRpc(obj) {
  const id = obj.id || `rpc-${++reqCounter}`;
  const payload = { ...obj, id };
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingResponses.delete(id);
      reject(new Error(`RPC timeout for ${obj.type}`));
    }, 30000);
    pendingResponses.set(id, { resolve, reject, timer });
    child.stdin.write(JSON.stringify(payload) + "\n", "utf8");
  });
}

function sendRawRpc(obj) {
  child.stdin.write(JSON.stringify(obj) + "\n", "utf8");
}

let stdoutBuf = Buffer.alloc(0);
child.stdout.on("data", (chunk) => {
  stdoutBuf = Buffer.concat([stdoutBuf, chunk]);
  let idx;
  while ((idx = stdoutBuf.indexOf(0x0a)) !== -1) {
    let line = stdoutBuf.subarray(0, idx).toString("utf8");
    stdoutBuf = stdoutBuf.subarray(idx + 1);
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (!line.trim()) continue;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      continue;
    }

    if (rec.type === "response" && rec.id && pendingResponses.has(rec.id)) {
      const p = pendingResponses.get(rec.id);
      clearTimeout(p.timer);
      pendingResponses.delete(rec.id);
      p.resolve(rec);
      continue;
    }

    if (rec.type === "extension_ui_request") {
      if (["confirm", "select", "input", "editor"].includes(rec.method)) {
        pendingUiRequests.set(rec.id, rec);
      }
      pushEvent(rec);
      continue;
    }

    if (rec.type === "agent_start") {
      running = true;
      currentText = "";
      currentToolCalls = [];
    } else if (rec.type === "message_update" && rec.assistantMessageEvent?.type === "text_delta") {
      currentText += rec.assistantMessageEvent.delta || "";
    } else if (rec.type === "tool_execution_start") {
      currentToolCalls.push({
        id: rec.toolCallId,
        name: rec.toolName,
        args: rec.args,
      });
    } else if (rec.type === "tool_execution_end") {
      const tc = currentToolCalls.find((t) => t.id === rec.toolCallId);
      if (tc) {
        tc.isError = !!rec.isError;
        tc.durationMs = rec.durationMs;
      }
    } else if (rec.type === "message_end" && rec.message?.role === "assistant") {
      const parts = Array.isArray(rec.message.content) ? rec.message.content : [];
      const text = parts.filter((b) => b.type === "text").map((b) => b.text).join("");
      if (text) currentText = text;
    } else if (rec.type === "agent_settled") {
      running = false;
      lastTurnSummary = {
        aborted: !!rec.aborted,
        text: currentText,
        toolCalls: currentToolCalls,
        settledAt: new Date().toISOString(),
      };
      const waiters = settledWaiters;
      settledWaiters = [];
      for (const w of waiters) w.resolve(lastTurnSummary);
    }

    pushEvent(rec);
  }
});

child.stderr.on("data", (chunk) => {
  stderrTail = (stderrTail + chunk.toString("utf8")).slice(-4000);
});

function cleanupAndExit(code = 0) {
  try {
    if (fs.existsSync(metaPath)) fs.unlinkSync(metaPath);
  } catch {}
  try {
    server.close();
  } catch {}
  process.exit(code);
}

child.on("exit", (code) => {
  for (const [, p] of pendingResponses) {
    clearTimeout(p.timer);
    p.reject(new Error(`Pi exited with code ${code}`));
  }
  pendingResponses.clear();
  for (const w of settledWaiters) {
    w.reject(new Error(`Pi exited with code ${code}: ${stderrTail}`));
  }
  settledWaiters = [];
  cleanupAndExit(code ?? 0);
});

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(body);
}

function waitForSettled(timeoutMs) {
  return new Promise((resolve, reject) => {
    const entry = {
      resolve: (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      reject: (err) => {
        clearTimeout(timer);
        reject(err);
      },
    };
    const timer = setTimeout(() => {
      settledWaiters = settledWaiters.filter((w) => w !== entry);
      resolve({
        timedOut: true,
        running,
        partialText: currentText,
        toolCalls: currentToolCalls,
        pendingUiRequests: [...pendingUiRequests.values()],
      });
    }, timeoutMs);
    settledWaiters.push(entry);
  });
}

const server = http.createServer(async (req, res) => {
  if (req.headers["x-pi-token"] !== token) {
    return sendJson(res, 403, { ok: false, error: "Forbidden" });
  }
  try {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const body = req.method === "POST" ? await readJsonBody(req) : {};

    if (url.pathname === "/state") {
      const resp = await sendRpc({ type: "get_state" });
      return sendJson(res, 200, {
        ok: true,
        running,
        state: resp.data,
        pendingUiRequests: [...pendingUiRequests.values()],
        lastTurnSummary,
        stderrTail,
      });
    }

    if (url.pathname === "/events") {
      const limit = Number(url.searchParams.get("limit") || 50);
      return sendJson(res, 200, { ok: true, events: recentEvents.slice(-limit) });
    }

    if (url.pathname === "/prompt") {
      const message = String(body.message || "");
      const wait = body.wait !== false;
      const timeoutMs = Number(body.timeoutMs || 180000);
      const waitPromise = wait ? waitForSettled(timeoutMs) : null;
      const rpcReq = { type: "prompt", message };
      if (running && body.streamingBehavior) rpcReq.streamingBehavior = body.streamingBehavior;
      const resp = await sendRpc(rpcReq);
      if (!resp.success) {
        return sendJson(res, 400, { ok: false, error: resp.error || "Prompt failed" });
      }
      if (!wait || resp.data?.disposition === "handled") {
        return sendJson(res, 200, { ok: true, disposition: resp.data?.disposition, running });
      }
      const result = await waitPromise;
      return sendJson(res, 200, { ok: true, disposition: resp.data?.disposition, ...result });
    }

    if (url.pathname === "/steer") {
      const resp = await sendRpc({ type: "steer", message: String(body.message || "") });
      return sendJson(res, resp.success ? 200 : 400, { ok: resp.success, data: resp.data, error: resp.error });
    }

    if (url.pathname === "/follow-up") {
      const resp = await sendRpc({ type: "follow_up", message: String(body.message || "") });
      return sendJson(res, resp.success ? 200 : 400, { ok: resp.success, data: resp.data, error: resp.error });
    }

    if (url.pathname === "/ui-reply") {
      const id = String(body.id || "");
      if (!pendingUiRequests.has(id)) {
        return sendJson(res, 404, { ok: false, error: `No pending UI request with id '${id}'` });
      }
      pendingUiRequests.delete(id);
      const reply = { type: "extension_ui_response", id };
      if (body.cancelled) reply.cancelled = true;
      else if (typeof body.confirmed === "boolean") reply.confirmed = body.confirmed;
      else if (body.value !== undefined) reply.value = String(body.value);
      sendRawRpc(reply);
      return sendJson(res, 200, { ok: true });
    }

    if (url.pathname === "/abort") {
      const resp = await sendRpc({ type: "abort" });
      return sendJson(res, resp.success ? 200 : 400, { ok: resp.success, error: resp.error });
    }

    if (url.pathname === "/close") {
      sendJson(res, 200, { ok: true, closing: true });
      child.stdin.end();
      setTimeout(() => {
        try { child.kill(); } catch {}
        cleanupAndExit(0);
      }, 2000);
      return;
    }

    return sendJson(res, 404, { ok: false, error: "Unknown route" });
  } catch (err) {
    return sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : String(err) });
  }
});

server.listen(0, "127.0.0.1", async () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  let stateData = null;
  try {
    const st = await sendRpc({ type: "get_state" });
    stateData = st.data;
  } catch {}
  const meta = {
    sessionId,
    pid: process.pid,
    childPid: child.pid,
    port,
    token,
    cwd,
    model: stateData?.model ? `${stateData.model.provider}/${stateData.model.id}` : model || "default",
    sessionFile: stateData?.sessionFile || null,
    startedAt: new Date().toISOString(),
  };
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2), "utf8");
  process.stdout.write(JSON.stringify({ ready: true, ...meta }) + "\n");
});
