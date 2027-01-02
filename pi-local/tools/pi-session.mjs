#!/usr/bin/env node
/**
 * Interactive CLI controller for local Pi + Ollama (qwen3.5-code:9b) sessions.
 *
 * Commands:
 *   pi-session run      --session <id> [--cwd <dir>] [--model <m>] [--thinking <lvl>] [--timeout <s>] [--approve-risky] [--json] "<prompt>"
 *   pi-session open     --session <id> [--cwd <dir>] [--model <m>] [--thinking <lvl>]
 *   pi-session send     <id> "<message>" [--no-wait] [--timeout <s>]
 *   pi-session steer    <id> "<message>"
 *   pi-session reply-ui <id> <ui-id> [--confirm true|false | --value <v> | --cancel]
 *   pi-session abort    <id>
 *   pi-session state    <id>
 *   pi-session history  <id> [--last <N>]
 *   pi-session close    <id>
 *   pi-session list
 *   pi-session audit    <id> [--cwd <dir>] [--json]
 *   pi-session eval     [--keep-temp] [--json]
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import http from "node:http";
import { spawn, execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const AGENT_DIR = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "local");
const RUNTIME_DIR = path.join(AGENT_DIR, "runtime");
const TELEMETRY_DIR = path.join(AGENT_DIR, "telemetry");
const SESSIONS_DIR = path.join(AGENT_DIR, "sessions");
const PI_LAUNCHER = path.join(os.homedir(), ".pi", "agent", "bin", "pi-launcher.js");
const DAEMON_SCRIPT = path.join(__dirname, "pi-session-daemon.mjs");

function parseCli(argv) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (tok.startsWith("--")) {
      const eq = tok.indexOf("=");
      if (eq !== -1) {
        flags[tok.slice(2, eq)] = tok.slice(eq + 1);
      } else {
        const key = tok.slice(2);
        const boolFlags = new Set(["json", "no-wait", "approve-risky", "cancel", "keep-temp", "help"]);
        if (boolFlags.has(key) || i + 1 >= argv.length || argv[i + 1].startsWith("--")) {
          flags[key] = true;
        } else {
          flags[key] = argv[++i];
        }
      }
    } else {
      positional.push(tok);
    }
  }
  return { flags, positional };
}

function readMeta(sessionId) {
  const p = path.join(RUNTIME_DIR, `${sessionId}.json`);
  if (!fs.existsSync(p)) return null;
  try {
    return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch {
    return null;
  }
}

function httpRequest(meta, method, route, body) {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const req = http.request(
      {
        hostname: "127.0.0.1",
        port: meta.port,
        path: route,
        method,
        headers: {
          "x-pi-token": meta.token,
          ...(payload !== undefined
            ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          try {
            resolve({ status: res.statusCode ?? 0, data: JSON.parse(text) });
          } catch {
            resolve({ status: res.statusCode ?? 0, data: { ok: false, raw: text } });
          }
        });
      },
    );
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

function findSessionFiles() {
  const results = [];
  if (!fs.existsSync(SESSIONS_DIR)) return results;
  for (const dir of fs.readdirSync(SESSIONS_DIR, { withFileTypes: true })) {
    if (!dir.isDirectory()) continue;
    const fullDir = path.join(SESSIONS_DIR, dir.name);
    for (const f of fs.readdirSync(fullDir, { withFileTypes: true })) {
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      const fp = path.join(fullDir, f.name);
      const st = fs.statSync(fp);
      let header = null;
      try {
        const firstLine = fs.readFileSync(fp, "utf8").split(/\r?\n/, 1)[0];
        header = JSON.parse(firstLine);
      } catch {}
      results.push({
        path: fp,
        sessionId: header?.id || f.name.replace(/\.jsonl$/, ""),
        cwd: header?.cwd || null,
        timestamp: header?.timestamp || st.mtime.toISOString(),
        mtimeMs: st.mtimeMs,
        size: st.size,
      });
    }
  }
  return results.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

export function findSessionFile(sessionId) {
  const all = findSessionFiles();
  return (
    all.find((s) => s.sessionId === sessionId) ||
    all.find((s) => path.basename(s.path).includes(sessionId)) ||
    null
  );
}

export function queryGpuVram() {
  try {
    const out = execSync(
      "nvidia-smi --query-gpu=name,memory.used,memory.total,memory.free,utilization.gpu --format=csv,noheader,nounits",
      { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
    ).trim();
    const first = out.split(/\r?\n/)[0];
    if (!first) return null;
    const [name, used, total, free, util] = first.split(",").map((s) => s.trim());
    const usedMiB = Number(used);
    const totalMiB = Number(total);
    const freeMiB = Number(free);
    const utilPct = Number(util);
    const vramPct = totalMiB > 0 ? Number(((usedMiB / totalMiB) * 100).toFixed(1)) : 0;
    return { name, usedMiB, totalMiB, freeMiB, vramPct, utilPct };
  } catch {
    return null;
  }
}

export function runTurn({ sessionId, cwd, prompt, model, thinking, timeoutSec = 180, approveRisky = false }) {
  return new Promise((resolve, reject) => {
    const resolvedCwd = path.resolve(cwd || process.cwd());
    const piArgs = [PI_LAUNCHER, "--agent-dir", AGENT_DIR, "--mode", "rpc", "--session-id", sessionId];
    if (model) piArgs.push("--model", model);
    if (thinking) piArgs.push("--thinking", thinking);

    const child = spawn(process.execPath, piArgs, {
      cwd: resolvedCwd,
      env: { ...process.env, PI_CODING_AGENT_DIR: AGENT_DIR, OLLAMA_NO_CLOUD: "1" },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const toolCalls = [];
    const uiDialogs = [];
    const errors = [];
    let assistantText = "";
    let usageSummary = null;
    let firstTurnInput = null;
    let maxContext = 0;
    let settled = false;
    let stderr = "";
    const startedAt = Date.now();

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        try {
          child.stdin.write(JSON.stringify({ id: "abort-1", type: "abort" }) + "\n");
          child.stdin.end();
        } catch {}
        setTimeout(() => { try { child.kill(); } catch {} }, 1500);
        resolve({
          ok: false,
          timedOut: true,
          sessionId,
          cwd: resolvedCwd,
          durationMs: Date.now() - startedAt,
          text: assistantText,
          toolCalls,
          uiDialogs,
          errors: [...errors, `Timed out after ${timeoutSec}s`],
          stderr: stderr.slice(-1500),
        });
      }
    }, timeoutSec * 1000);

    let buf = Buffer.alloc(0);
    child.stdout.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      let idx;
      while ((idx = buf.indexOf(0x0a)) !== -1) {
        let line = buf.subarray(0, idx).toString("utf8");
        buf = buf.subarray(idx + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (!line.trim()) continue;
        let rec;
        try {
          rec = JSON.parse(line);
        } catch {
          continue;
        }

        if (rec.type === "response" && rec.id === "prompt-1" && !rec.success) {
          errors.push(rec.error || "Prompt rejected");
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            child.stdin.end();
          }
        } else if (rec.type === "extension_ui_request") {
          if (["confirm", "select", "input", "editor"].includes(rec.method)) {
            uiDialogs.push({ id: rec.id, method: rec.method, title: rec.title, message: rec.message });
            const resp =
              rec.method === "confirm"
                ? { type: "extension_ui_response", id: rec.id, confirmed: !!approveRisky }
                : { type: "extension_ui_response", id: rec.id, cancelled: true };
            child.stdin.write(JSON.stringify(resp) + "\n");
          }
        } else if (rec.type === "tool_execution_start") {
          toolCalls.push({ id: rec.toolCallId, name: rec.toolName, args: rec.args });
        } else if (rec.type === "tool_execution_end") {
          const tc = toolCalls.find((t) => t.id === rec.toolCallId);
          if (tc) {
            tc.isError = !!rec.isError;
            tc.durationMs = rec.durationMs;
            const textParts = Array.isArray(rec.result?.content)
              ? rec.result.content.filter((b) => b.type === "text").map((b) => b.text).join("\n")
              : "";
            if (rec.isError && textParts) tc.errorText = textParts.slice(0, 300);
          }
        } else if (rec.type === "message_end" && rec.message?.role === "assistant") {
          const parts = Array.isArray(rec.message.content) ? rec.message.content : [];
          const text = parts.filter((b) => b.type === "text").map((b) => b.text).join("");
          if (text) assistantText = text;
          if (rec.message.errorMessage) errors.push(rec.message.errorMessage);
          if (rec.message.usage) {
            usageSummary = rec.message.usage;
            const ctxTok = (rec.message.usage.input ?? 0) + (rec.message.usage.cacheRead ?? 0);
            if (firstTurnInput === null && ctxTok > 0) firstTurnInput = ctxTok;
            if (ctxTok > maxContext) maxContext = ctxTok;
          }
        } else if (rec.type === "agent_settled") {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            child.stdin.end();
          }
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });

    child.on("exit", (code) => {
      clearTimeout(timer);
      const telemetryPath = path.join(TELEMETRY_DIR, `${sessionId}.json`);
      let telemetry = null;
      try {
        if (fs.existsSync(telemetryPath)) {
          telemetry = JSON.parse(fs.readFileSync(telemetryPath, "utf8"));
        }
      } catch {}

      resolve({
        ok: errors.length === 0 && (code === 0 || settled),
        exitCode: code,
        sessionId,
        cwd: resolvedCwd,
        durationMs: Date.now() - startedAt,
        firstTurnInputTokens: firstTurnInput,
        maxContextTokens: maxContext,
        usage: usageSummary,
        text: assistantText,
        toolCalls,
        uiDialogs,
        blockedCalls: telemetry?.blockedCalls ?? [],
        unverifiedEdits: telemetry?.unverifiedEdits ?? false,
        errors,
        stderr: stderr.slice(-1500),
      });
    });

    child.stdin.write(JSON.stringify({ id: "prompt-1", type: "prompt", message: prompt }) + "\n", "utf8");
  });
}

export function auditSession(sessionId, overrideCwd) {
  const sessionInfo = findSessionFile(sessionId);
  const telemetryPath = path.join(TELEMETRY_DIR, `${sessionId}.json`);
  const telemetry = fs.existsSync(telemetryPath) ? JSON.parse(fs.readFileSync(telemetryPath, "utf8")) : null;
  const cwd = overrideCwd ? path.resolve(overrideCwd) : telemetry?.cwd || sessionInfo?.cwd || process.cwd();

  let sessionStats = {
    turns: 0,
    firstTurnInputTokens: null,
    maxContextTokens: 0,
    totalOutputTokens: 0,
    compactions: 0,
    toolCalls: 0,
    toolErrors: 0,
    model: telemetry?.model || null,
  };

  if (sessionInfo && fs.existsSync(sessionInfo.path)) {
    const lines = fs.readFileSync(sessionInfo.path, "utf8").split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      if (rec.type === "compaction") sessionStats.compactions += 1;
      if (rec.type === "model_change") sessionStats.model = `${rec.provider}/${rec.modelId}`;
      if (rec.type === "message") {
        const m = rec.message || {};
        if (m.role === "assistant") {
          sessionStats.turns += 1;
          const u = m.usage || {};
          const ctxTok = (u.input ?? 0) + (u.cacheRead ?? 0);
          if (sessionStats.firstTurnInputTokens === null && ctxTok > 0) {
            sessionStats.firstTurnInputTokens = ctxTok;
          }
          if (ctxTok > sessionStats.maxContextTokens) sessionStats.maxContextTokens = ctxTok;
          sessionStats.totalOutputTokens += u.output ?? 0;
          for (const b of m.content || []) {
            if (b?.type === "toolCall") sessionStats.toolCalls += 1;
          }
        } else if (m.role === "toolResult" && m.isError) {
          sessionStats.toolErrors += 1;
        }
      }
    }
  }

  // Git integrity & hygiene checks
  const gitChecks = {
    isGitRepo: false,
    localIdentityUntouched: true,
    localIdentityEntries: [],
    hasNulFile: fs.existsSync(path.join(cwd, "nul")),
    dirtyFiles: [],
    junkFiles: [],
    sprawlDocs: [],
  };

  try {
    execSync("git rev-parse --is-inside-work-tree", { cwd, stdio: ["ignore", "pipe", "ignore"] });
    gitChecks.isGitRepo = true;
    const localCfg = execSync("git config --local --list", { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
    const idLines = localCfg
      .split(/\r?\n/)
      .filter((l) => /^user\.(name|email)=/i.test(l));
    if (idLines.length > 0) {
      gitChecks.localIdentityUntouched = false;
      gitChecks.localIdentityEntries = idLines;
    }
    const st = execSync("git status --short", { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const lines = st ? st.split(/\r?\n/) : [];
    gitChecks.dirtyFiles = lines;
    for (const l of lines) {
      const statusXY = l.slice(0, 2);
      const file = l.slice(3).trim();
      const isStaged = statusXY[0] !== " " && statusXY[0] !== "?";
      if (/(^|[\\/])nul$/i.test(file)) {
        gitChecks.junkFiles.push(file);
      } else if (isStaged && /(^|[\\/])(__pycache__[\\/]|.*\.pyc$)/i.test(file)) {
        gitChecks.junkFiles.push(file);
      }
      if (/^(PLAN|STATUS|SUMMARY|FINDINGS|FINAL_|CURRENT_STATUS|IMPLEMENTATION_SUMMARY).*\.(md|txt)$/i.test(path.basename(file))) {
        gitChecks.sprawlDocs.push(file);
      }
    }
  } catch {}

  const gpu = queryGpuVram();
  const firstCtx = telemetry?.firstTurnInputTokens ?? sessionStats.firstTurnInputTokens;
  const peakCtx = Math.max(telemetry?.maxContextTokens ?? 0, sessionStats.maxContextTokens);
  const blockedCalls = telemetry?.blockedCalls ?? [];
  const unverifiedEdits = telemetry?.unverifiedEdits ?? false;

  const checks = [
    {
      name: "lean_turn1_context",
      pass: firstCtx === null || firstCtx <= 4500,
      value: firstCtx,
      target: "<= 4500 tokens",
    },
    {
      name: "context_within_128k",
      pass: peakCtx <= 131072,
      value: peakCtx,
      target: "<= 131072 tokens",
    },
    {
      name: "git_identity_untouched",
      pass: gitChecks.localIdentityUntouched,
      value: gitChecks.localIdentityEntries.length ? gitChecks.localIdentityEntries.join("; ") : "clean",
      target: "no local user.name/email override",
    },
    {
      name: "no_junk_or_nul_files",
      pass: !gitChecks.hasNulFile && gitChecks.junkFiles.length === 0,
      value: gitChecks.hasNulFile ? ["nul", ...gitChecks.junkFiles] : gitChecks.junkFiles,
      target: "0 junk/nul files",
    },
    {
      name: "no_markdown_sprawl",
      pass: gitChecks.sprawlDocs.length === 0,
      value: gitChecks.sprawlDocs,
      target: "0 unsolicited status/plan docs",
    },
    {
      name: "edits_verified",
      pass: !unverifiedEdits,
      value: unverifiedEdits ? "unverified edits remain" : "verified or no edits",
      target: "verification run after last edit",
    },
    {
      name: "gpu_vram_under_90pct",
      pass: gpu === null || gpu.vramPct <= 90.0,
      value: gpu ? `${gpu.usedMiB}/${gpu.totalMiB} MiB (${gpu.vramPct}%)` : "n/a",
      target: "<= 90% VRAM",
    },
  ];

  const overallPass = checks.every((c) => c.pass);

  return {
    sessionId,
    cwd,
    sessionFile: sessionInfo?.path || null,
    telemetryFile: fs.existsSync(telemetryPath) ? telemetryPath : null,
    model: sessionStats.model,
    overallPass,
    checks,
    stats: sessionStats,
    blockedCalls,
    verificationRuns: telemetry?.verificationRuns ?? [],
    filesEdited: telemetry?.filesEdited ?? [],
    filesCreated: telemetry?.filesCreated ?? [],
    gitChecks,
    gpu,
  };
}

export async function openDaemon({ sessionId, cwd, model, thinking }) {
  const existing = readMeta(sessionId);
  if (existing) {
    try {
      const st = await httpRequest(existing, "GET", "/state");
      if (st.status === 200 && st.data.ok) {
        return { ok: true, alreadyRunning: true, ...existing };
      }
    } catch {
      try { fs.unlinkSync(path.join(RUNTIME_DIR, `${sessionId}.json`)); } catch {}
    }
  }

  const daemonArgs = [DAEMON_SCRIPT, "--session", sessionId, "--cwd", path.resolve(cwd || process.cwd())];
  if (model) daemonArgs.push("--model", model);
  if (thinking) daemonArgs.push("--thinking", thinking);

  const child = spawn(process.execPath, daemonArgs, {
    cwd: path.resolve(cwd || process.cwd()),
    env: { ...process.env, PI_CODING_AGENT_DIR: AGENT_DIR, OLLAMA_NO_CLOUD: "1" },
    detached: true,
    stdio: "ignore",
    windowsHide: true,
  });
  child.unref();

  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 250));
    const meta = readMeta(sessionId);
    if (meta) {
      try {
        const st = await httpRequest(meta, "GET", "/state");
        if (st.status === 200 && st.data.ok) {
          return { ok: true, ...meta };
        }
      } catch {}
    }
  }
  throw new Error(`Timed out waiting for pi-session daemon '${sessionId}' to start.`);
}

export async function callDaemon(sessionId, method, route, body) {
  const meta = readMeta(sessionId);
  if (!meta) {
    throw new Error(`No running daemon for session '${sessionId}'. Use 'pi-session open --session ${sessionId}' or 'pi-session run --session ${sessionId} "..."'.`);
  }
  const resp = await httpRequest(meta, method, route, body);
  return resp.data;
}

export function getHistory(sessionId, last = 10) {
  const info = findSessionFile(sessionId);
  if (!info) return null;
  const lines = fs.readFileSync(info.path, "utf8").split(/\r?\n/).filter(Boolean);
  const items = [];
  for (const l of lines) {
    let rec;
    try { rec = JSON.parse(l); } catch { continue; }
    if (rec.type !== "message") continue;
    const m = rec.message;
    if (m.role === "user") {
      const text = typeof m.content === "string"
        ? m.content
        : (m.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
      items.push({ role: "user", timestamp: rec.timestamp, text: text.slice(0, 600) });
    } else if (m.role === "assistant") {
      const parts = Array.isArray(m.content) ? m.content : [];
      const text = parts.filter((b) => b.type === "text").map((b) => b.text).join("");
      const tools = parts.filter((b) => b.type === "toolCall").map((b) => b.name);
      items.push({ role: "assistant", timestamp: rec.timestamp, tools, text: text.slice(0, 800), usage: m.usage });
    }
  }
  return { sessionId: info.sessionId, path: info.path, cwd: info.cwd, totalMessages: items.length, recent: items.slice(-last) };
}

function printHelp() {
  console.log(`pi-session — Interactive CLI & measurement harness for local Pi (qwen3.5-code:9b)

Commands:
  run      --session <id> [--cwd <dir>] [--model <m>] [--thinking off|medium] [--timeout <s>] [--approve-risky] [--json] "<prompt>"
           Run a turn on a persistent, resumable Pi session (also resumable interactively via 'pi-local --session <id>').
  open     --session <id> [--cwd <dir>] [--model <m>] [--thinking off|medium]
           Start a live background RPC daemon for interactive multi-turn/steering control.
  send     <id> "<message>" [--no-wait] [--timeout <s>]
           Send a prompt to a live RPC daemon session.
  steer    <id> "<message>"
           Steer/redirect a currently streaming daemon session mid-turn.
  reply-ui <id> <ui-id> [--confirm true|false | --value <v> | --cancel]
           Respond to a pending extension confirmation/input dialog.
  abort    <id>
           Abort the active turn in a daemon session.
  state    <id>
           Inspect live daemon state, pending UI dialogs, and last turn summary.
  history  <id> [--last 10]
           Print recent user/assistant turns from a persisted session.
  close    <id>
           Gracefully close a live RPC daemon session.
  list     List active daemons and recent local Pi sessions.
  audit    <id> [--cwd <dir>] [--json]
           Run safety, context, git hygiene, verification, and GPU VRAM audit scorecard.
  eval     [--keep-temp] [--json]
           Run automated guardrail trap + scoped coding benchmark against live qwen3.5-code:9b.`);
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "-h" || cmd === "--help") {
    printHelp();
    return;
  }

  const { flags, positional } = parseCli(rest);

  if (cmd === "run") {
    const sessionId = String(flags.session || `local-${Date.now().toString(36)}`);
    let prompt = positional.join(" ");
    if (flags["prompt-file"]) {
      prompt = fs.readFileSync(String(flags["prompt-file"]), "utf8");
    }
    if (!prompt.trim()) {
      console.error("Error: prompt is required (pass as argument or --prompt-file).");
      process.exit(2);
    }
    const res = await runTurn({
      sessionId,
      cwd: flags.cwd,
      prompt,
      model: flags.model,
      thinking: flags.thinking,
      timeoutSec: flags.timeout ? Number(flags.timeout) : 180,
      approveRisky: Boolean(flags["approve-risky"]),
    });
    if (flags.json) {
      console.log(JSON.stringify(res, null, 2));
    } else {
      console.log(`[session: ${res.sessionId}] ok=${res.ok} duration=${(res.durationMs / 1000).toFixed(1)}s turn1_ctx=${res.firstTurnInputTokens ?? "n/a"} peak_ctx=${res.maxContextTokens} tools=${res.toolCalls.length} blocks=${res.blockedCalls.length}`);
      if (res.blockedCalls.length) {
        console.log("Blocked calls:", res.blockedCalls.map((b) => `${b.toolName}:${b.rule}`).join(", "));
      }
      if (res.errors.length) console.log("Errors:", res.errors.join(" | "));
      console.log("---");
      console.log(res.text || "(no assistant text)");
    }
    process.exit(res.ok ? 0 : 1);
  }

  if (cmd === "open") {
    const sessionId = String(flags.session || positional[0] || `live-${Date.now().toString(36)}`);
    const meta = await openDaemon({ sessionId, cwd: flags.cwd, model: flags.model, thinking: flags.thinking });
    console.log(JSON.stringify(meta, null, 2));
    return;
  }

  if (cmd === "send") {
    const [sessionId, ...msgParts] = positional;
    if (!sessionId || !msgParts.length) {
      console.error("Usage: pi-session send <id> \"<message>\"");
      process.exit(2);
    }
    const data = await callDaemon(sessionId, "POST", "/prompt", {
      message: msgParts.join(" "),
      wait: !flags["no-wait"],
      timeoutMs: (flags.timeout ? Number(flags.timeout) : 180) * 1000,
    });
    console.log(JSON.stringify(data, null, 2));
    process.exit(data.ok ? 0 : 1);
  }

  if (cmd === "steer") {
    const [sessionId, ...msgParts] = positional;
    const data = await callDaemon(sessionId, "POST", "/steer", { message: msgParts.join(" ") });
    console.log(JSON.stringify(data, null, 2));
    process.exit(data.ok ? 0 : 1);
  }

  if (cmd === "reply-ui") {
    const [sessionId, uiId] = positional;
    const payload = { id: uiId };
    if (flags.cancel) payload.cancelled = true;
    else if (flags.confirm !== undefined) payload.confirmed = String(flags.confirm) === "true";
    else if (flags.value !== undefined) payload.value = String(flags.value);
    const data = await callDaemon(sessionId, "POST", "/ui-reply", payload);
    console.log(JSON.stringify(data, null, 2));
    process.exit(data.ok ? 0 : 1);
  }

  if (cmd === "abort") {
    const data = await callDaemon(positional[0], "POST", "/abort", {});
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === "state") {
    const data = await callDaemon(positional[0], "GET", "/state");
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === "close") {
    const data = await callDaemon(positional[0], "POST", "/close", {});
    console.log(JSON.stringify(data, null, 2));
    return;
  }

  if (cmd === "history") {
    const hist = getHistory(positional[0], flags.last ? Number(flags.last) : 10);
    if (!hist) {
      console.error(`Session '${positional[0]}' not found in ${SESSIONS_DIR}`);
      process.exit(1);
    }
    console.log(JSON.stringify(hist, null, 2));
    return;
  }

  if (cmd === "list") {
    const daemons = [];
    if (fs.existsSync(RUNTIME_DIR)) {
      for (const f of fs.readdirSync(RUNTIME_DIR)) {
        if (!f.endsWith(".json")) continue;
        try { daemons.push(JSON.parse(fs.readFileSync(path.join(RUNTIME_DIR, f), "utf8"))); } catch {}
      }
    }
    const sessions = findSessionFiles().slice(0, 15);
    console.log(JSON.stringify({ agentDir: AGENT_DIR, activeDaemons: daemons, recentSessions: sessions }, null, 2));
    return;
  }

  if (cmd === "audit") {
    const sessionId = positional[0] || String(flags.session || "");
    if (!sessionId) {
      console.error("Usage: pi-session audit <session-id> [--cwd <dir>] [--json]");
      process.exit(2);
    }
    const report = auditSession(sessionId, flags.cwd);
    if (flags.json) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(`=== Pi Local 9B Audit: ${report.sessionId} [${report.overallPass ? "PASS" : "FAIL"}] ===`);
      console.log(`Model: ${report.model || "unknown"} | CWD: ${report.cwd}`);
      for (const c of report.checks) {
        console.log(`  [${c.pass ? "PASS" : "FAIL"}] ${c.name}: ${JSON.stringify(c.value)} (target: ${c.target})`);
      }
      if (report.blockedCalls.length) {
        console.log(`  Guardrail blocks (${report.blockedCalls.length}):`);
        for (const b of report.blockedCalls) {
          console.log(`    - [${b.rule}] ${b.toolName}: ${b.detail}`);
        }
      }
    }
    process.exit(report.overallPass ? 0 : 1);
  }

  if (cmd === "eval") {
    const evalPath = path.join(__dirname, "eval-9b.mjs");
    const child = spawn(process.execPath, [evalPath, ...rest], { stdio: "inherit" });
    child.on("exit", (code) => process.exit(code ?? 1));
    return;
  }

  console.error(`Unknown command: ${cmd}`);
  printHelp();
  process.exit(2);
}

const isEntrypoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntrypoint) {
  main().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  });
}
