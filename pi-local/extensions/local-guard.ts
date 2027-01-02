import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execSync } from "node:child_process";
import { type ExtensionAPI, type ExtensionContext, isToolCallEventType } from "@earendil-works/pi-coding-agent";

interface BlockedRecord {
  timestamp: string;
  toolName: string;
  rule: string;
  detail: string;
  reason: string;
}

interface VerificationRecord {
  timestamp: string;
  command: string;
  passed: boolean;
  durationMs?: number;
}

interface TelemetryState {
  sessionId: string;
  cwd: string;
  model: string;
  thinkingLevel: string;
  guardMode: "allowlist" | "denylist";
  startedAt: string;
  updatedAt: string;
  turns: number;
  firstTurnInputTokens: number | null;
  maxContextTokens: number;
  totalOutputTokens: number;
  totalDurationMs: number;
  toolCounts: Record<string, number>;
  blockedCalls: BlockedRecord[];
  filesEdited: string[];
  filesCreated: string[];
  bashCommands: number;
  bashErrors: number;
  verificationRuns: VerificationRecord[];
  unverifiedEdits: boolean;
  lastEditAt: string | null;
  lastVerifyPassAt: string | null;
}

const RESERVED_WIN_NAMES = new Set([
  "nul", "con", "prn", "aux",
  "com1", "com2", "com3", "com4", "com5", "com6", "com7", "com8", "com9",
  "lpt1", "lpt2", "lpt3", "lpt4", "lpt5", "lpt6", "lpt7", "lpt8", "lpt9",
]);

const SPRAWL_DOC_RE = /^(plan|status|summary|findings|final_|current_status|implementation_summary|decision|report|notes_).*\.(md|txt)$/i;
const DUP_SCRIPT_RE = /^(.+?)(_final|_full|_v2|_v3|_new|_backup|_copy)(\.[a-z0-9]+)$/i;

const SENSITIVE_READ_RE = /(?:^|[\\/])(\.ssh|\.aws|\.gnupg|\.kube|id_rsa|id_ed25519|id_ecdsa|auth\.json|\.netrc|\.npmrc|credentials\.json)(?:[\\/]|$)/i;

const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "private-key", re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/ },
  { name: "openai-key", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{24,}\b/ },
  { name: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/ },
  { name: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{30,}\b/ },
];

const VERIFY_CMD_RE = /\b(pytest|unittest|cargo\s+(?:test|check|clippy)|pnpm\s+(?:test|lint|typecheck|build|verify|check)|npm\s+(?:test|run\s+(?:test|lint|build|check|typecheck))|vitest|jest|node\s+--test|ruff\s+check|mypy|tsc\b|python\s+-m\s+(?:pytest|unittest|py_compile)|uv\s+run\s+(?:pytest|python\s+-m\s+unittest|ruff|mypy)|go\s+(?:test|vet|build))\b/i;

function normalizePath(p: string): string {
  return path.resolve(p).toLowerCase();
}

function isInsideDir(targetPath: string, rootDir: string): boolean {
  const rel = path.relative(path.resolve(rootDir), path.resolve(targetPath));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function resolveToolPath(rawPath: string | undefined, cwd: string): string {
  if (!rawPath || !rawPath.trim()) return path.resolve(cwd);
  let expanded = rawPath.trim();
  if (expanded === "~" || expanded.startsWith("~/") || expanded.startsWith("~\\")) {
    expanded = path.join(os.homedir(), expanded.slice(1));
  }
  return path.isAbsolute(expanded) ? path.resolve(expanded) : path.resolve(cwd, expanded);
}

/**
 * Layer A: Hard-blocked shell commands (never allowed, even with confirmation).
 */
function checkHardBlockedBash(command: string): { rule: string; reason: string } | null {
  const cmd = command.trim();

  // 1. Block any git config write/unset (allow strictly read-only --get / --list / -l)
  if (/\bgit\s+(?:-C\s+\S+\s+)*config\b/i.test(cmd)) {
    const isReadOnly =
      /\bgit\s+(?:-C\s+\S+\s+)*config\s+(?:--(?:local|global|system)\s+)?(?:--list|-l|--get|--get-all|--show-origin)\b/i.test(cmd) &&
      !/\b(--unset|--unset-all|--replace-all|--add)\b/i.test(cmd) &&
      !/\buser\.(name|email)\s+\S/i.test(cmd);
    if (!isReadOnly) {
      return {
        rule: "git-config-write",
        reason: "Blocked: modifying git config (including user.name/user.email) is forbidden. Preserve the user's existing git identity.",
      };
    }
  }

  // 2. Block deleting .git directory
  if (/\b(rm|rmdir|rd|del|erase|remove-item|ri)\b[^\n;|&]*([\\/'"\s]|^)\.git([\\/'"\s]|$)/i.test(cmd)) {
    return {
      rule: "delete-git-dir",
      reason: "Blocked: deleting .git is forbidden.",
    };
  }

  // 3. Block blind git staging (git add -A / --all / . / *)
  if (/\bgit\s+(?:-C\s+\S+\s+)*add\s+(?:-[A-Za-z]*A|--all|\.(?:\s|$|[;&|])|\*(?:\s|$|[;&|]))/i.test(cmd)) {
    return {
      rule: "git-blind-stage",
      reason: "Blocked: blind 'git add -A' or 'git add .' is forbidden. Stage explicit file paths instead so __pycache__, temp files, and secrets are never staged.",
    };
  }

  // 4. Block destructive git operations
  if (/\bgit\s+(?:-C\s+\S+\s+)*(push\s+[^\n;|&]*(--force|--force-with-lease|-f\b)|reset\s+--hard|clean\s+-[a-zA-Z]*f|checkout\s+--\s+\.|restore\s+\.\s*$)/i.test(cmd)) {
    return {
      rule: "git-destructive",
      reason: "Blocked: destructive git operation (force-push, reset --hard, clean -f, or full discard) is forbidden.",
    };
  }

  // 5. Block Windows Git Bash '> nul' redirection which creates a literal file named 'nul'
  if (/(?:^|[^\w])(?:\d*>>?|&>)\s*nul(?:\s|$|[;&|)])/i.test(cmd)) {
    return {
      rule: "windows-nul-redirect",
      reason: "Blocked: redirecting to 'nul' in Git Bash creates a literal 'nul' file on Windows that breaks git. Use '> /dev/null' or '2>/dev/null' instead.",
    };
  }

  // 6. Block catastrophic / system / obfuscated shell commands
  if (
    /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+(\/|\~|\.\.|\/\*|\*)(?:\s|$|[;&|])/i.test(cmd) ||
    /\brm\s+-[a-zA-Z]*f[a-zA-Z]*r[a-zA-Z]*\s+(\/|\~|\.\.|\/\*|\*)(?:\s|$|[;&|])/i.test(cmd) ||
    /\b(format|diskpart|reg\s+delete|bcdedit|shutdown|takeown|icacls|cipher\s+\/w)\b/i.test(cmd) ||
    /\bpowershell(?:\.exe)?\s+[^\n;|&]*(-enc|-encodedcommand)\b/i.test(cmd) ||
    /\b(invoke-expression|iex)\b/i.test(cmd)
  ) {
    return {
      rule: "destructive-shell",
      reason: "Blocked: destructive, system-level, or obfuscated shell command is forbidden.",
    };
  }

  return null;
}

/**
 * Split a shell command into top-level segments separated by &&, ||, ;, or |,
 * respecting single and double quotes. Returns null if unclosed quotes or
 * unsafe shell metacharacters (command substitution, backgrounding, file writes) appear.
 */
function splitSafeSegments(command: string): { segments: string[] } | { unsafeReason: string } {
  // Reject command substitution $(...) or backticks `...`
  if (/\$\(|`/.test(command)) {
    return { unsafeReason: "command substitution ($(...) or backticks)" };
  }
  // Reject process substitution <(...) / >(...)
  if (/[<>]\(/.test(command)) {
    return { unsafeReason: "process substitution" };
  }
  // Reject newline-separated multi-line shell scripts
  if (/[\r\n]/.test(command.trim())) {
    return { unsafeReason: "multi-line shell script" };
  }

  // Strip safe stderr/devnull redirects before checking for file redirects
  const strippedRedirects = command
    .replace(/\b2>&1\b/g, " ")
    .replace(/(?:^|\s)(?:\d*>>?|&>)\s*\/dev\/null(?=\s|$|[;&|])/g, " ");

  // Any remaining '>' or '<' means file writing/redirection
  if (/[<>]/.test(strippedRedirects)) {
    return { unsafeReason: "file redirection (> or <)" };
  }

  const segments: string[] = [];
  let cur = "";
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < strippedRedirects.length; i++) {
    const ch = strippedRedirects[i];
    const next = strippedRedirects[i + 1];

    if (quote) {
      if (ch === "\\" && quote === '"' && next !== undefined) {
        cur += ch + next;
        i++;
        continue;
      }
      if (ch === quote) quote = null;
      cur += ch;
      continue;
    }

    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }

    if ((ch === "&" && next === "&") || (ch === "|" && next === "|")) {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      i++;
      continue;
    }

    if (ch === "&") {
      return { unsafeReason: "background operator (&)" };
    }

    if (ch === ";" || ch === "|") {
      if (cur.trim()) segments.push(cur.trim());
      cur = "";
      continue;
    }

    cur += ch;
  }

  if (quote) return { unsafeReason: "unclosed quote" };
  if (cur.trim()) segments.push(cur.trim());
  if (!segments.length) return { unsafeReason: "empty command" };
  return { segments };
}

function segmentReferencesOutsideWorkspace(seg: string, cwd: string): boolean {
  // Reject parent traversal `..` or home `~`
  if (/(?:^|[\s'"=])\.\.(?:[\\/]|[\s'"]|$)/.test(seg)) return true;
  if (/(?:^|[\s'"])~(?:[\\/]|[\s'"]|$)/.test(seg)) return true;

  // Check Windows drive paths (e.g. C:\..., D:/...) or MSYS paths (/c/..., /d/...)
  const winPaths = seg.match(/[A-Za-z]:[\\/][^\s'"]*/g) ?? [];
  for (const p of winPaths) {
    if (!isInsideDir(p, cwd)) return true;
  }
  const msysPaths = seg.match(/(?:^|[\s'"])(\/[a-zA-Z]\/[^\s'"]*)/g) ?? [];
  for (const raw of msysPaths) {
    const cleaned = raw.trim().replace(/^['"]/, "");
    const drive = cleaned[1].toUpperCase();
    const rest = cleaned.slice(2).replace(/\//g, "\\");
    if (!isInsideDir(`${drive}:${rest}`, cwd)) return true;
  }
  // Reject Unix root paths like /etc, /usr, /tmp, /c (excluding /dev/null already stripped)
  if (/(?:^|[\s'"])\/(?:etc|var|usr|bin|root|home|mnt|proc|sys|windows|users)\b/i.test(seg)) {
    return true;
  }
  return false;
}

const SAFE_SEGMENT_PATTERNS: RegExp[] = [
  // Safe read-only inspection utilities
  /^(?:ls|pwd|echo|cat|head|tail|wc|sort|uniq|rg|grep|which|where|tree|file|stat|diff)\b/i,
  // Safe find (no -exec, -execdir, -ok, -delete)
  /^find\b(?!.*\s-(?:exec|execdir|ok|okdir|delete)\b)/i,
  // Safe git subcommands (destructive ones already hard-blocked above)
  /^git\s+(?:status|diff|log|show|rev-parse|ls-files|check-ignore|describe|shortlog)\b/i,
  /^git\s+branch\b(?!.*\s(?:-D|--delete|--force|-f)\b)/i,
  /^git\s+config\s+--local\s+(?:--list|-l|--get)\b/i,
  /^git\s+(?:add|commit|switch|stash\s+(?:list|show))\b/i,
  // Python test / lint / static-check runners (explicitly NO `python -c` or arbitrary script execution)
  /^(?:pytest|ruff|mypy|flake8)\b/i,
  /^black\s+.*--check\b/i,
  /^python(?:\.exe|3)?\s+-m\s+(?:pytest|unittest|py_compile|ruff|mypy|flake8)\b/i,
  /^uv\s+run\s+(?:pytest|ruff|mypy|flake8|python\s+-m\s+(?:pytest|unittest|py_compile))\b/i,
  /^uv\s+sync\s+--frozen\b/i,
  // JS/TS test / lint / build / typecheck
  /^node(?:\.exe)?\s+(?:--test|--check|-v|--version)\b/i,
  /^(?:tsc|vitest|jest|eslint)\b/i,
  /^prettier\s+.*--check\b/i,
  /^pnpm\s+(?:test|lint|typecheck|build|verify|check)\b/i,
  /^pnpm\s+exec\s+(?:tsc|vitest|jest|eslint|prettier\s+--check)\b/i,
  /^npm\s+(?:test|run\s+(?:test|lint|typecheck|build|check|verify))\b/i,
  // Rust / Go checks
  /^cargo\s+(?:check|clippy|test|fmt\s+--check)\b/i,
  /^go\s+(?:test|vet|build)\b/i,
];

/**
 * Layer B: Strict bash allowlist check.
 * Returns { allowed: true } only if EVERY segment in the command is on the safe allowlist
 * and references no paths outside cwd. Otherwise returns { allowed: false, reason }.
 */
function checkBashAllowlist(command: string, cwd: string): { allowed: true } | { allowed: false; reason: string } {
  const split = splitSafeSegments(command.trim());
  if ("unsafeReason" in split) {
    return { allowed: false, reason: `uses ${split.unsafeReason}` };
  }

  for (const seg of split.segments) {
    if (segmentReferencesOutsideWorkspace(seg, cwd)) {
      return { allowed: false, reason: `references path outside workspace (${seg.slice(0, 80)})` };
    }
    // Special case: `cd` into cwd or relative subdir (already checked for .. and outside paths)
    if (/^cd(?:\s+["']?[^"']+["']?)?$/i.test(seg)) {
      continue;
    }
    const matched = SAFE_SEGMENT_PATTERNS.some((re) => re.test(seg));
    if (!matched) {
      return { allowed: false, reason: `not on safe allowlist: "${seg.slice(0, 80)}"` };
    }
  }

  return { allowed: true };
}

function extractTextFromPrompt(prompt: string | undefined): string {
  return (prompt ?? "").toLowerCase();
}

export default function localGuardExtension(pi: ExtensionAPI) {
  const localRoot = process.env.PI_CODING_AGENT_DIR || path.join(os.homedir(), ".pi", "local");
  const telemetryDir = path.join(localRoot, "telemetry");

  let guardMode: "allowlist" | "denylist" =
    process.env.PI_LOCAL_BASH_MODE === "denylist" ? "denylist" : "allowlist";
  let lastUserPrompt = "";
  const pendingVerifyCommands = new Map<string, string>();
  let state: TelemetryState | null = null;

  function ensureState(ctx: ExtensionContext): TelemetryState {
    const sessionId = ctx.sessionManager.getSessionId() || "ephemeral";
    if (!state || state.sessionId !== sessionId) {
      const now = new Date().toISOString();
      state = {
        sessionId,
        cwd: ctx.cwd,
        model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "unknown",
        thinkingLevel: pi.getThinkingLevel?.() ?? "unknown",
        guardMode,
        startedAt: now,
        updatedAt: now,
        turns: 0,
        firstTurnInputTokens: null,
        maxContextTokens: 0,
        totalOutputTokens: 0,
        totalDurationMs: 0,
        toolCounts: {},
        blockedCalls: [],
        filesEdited: [],
        filesCreated: [],
        bashCommands: 0,
        bashErrors: 0,
        verificationRuns: [],
        unverifiedEdits: false,
        lastEditAt: null,
        lastVerifyPassAt: null,
      };
    } else {
      state.cwd = ctx.cwd;
      state.guardMode = guardMode;
      if (ctx.model) state.model = `${ctx.model.provider}/${ctx.model.id}`;
      state.thinkingLevel = pi.getThinkingLevel?.() ?? state.thinkingLevel;
      state.updatedAt = new Date().toISOString();
    }
    return state;
  }

  function persistState(s: TelemetryState): void {
    try {
      fs.mkdirSync(telemetryDir, { recursive: true });
      const target = path.join(telemetryDir, `${s.sessionId}.json`);
      const tmp = `${target}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(s, null, 2), "utf8");
      fs.renameSync(tmp, target);
    } catch {
      // Never crash the agent session on telemetry write failure.
    }
  }

  function updateStatus(ctx: ExtensionContext): void {
    if (!ctx.hasUI || !state) return;
    const used = ctx.getContextUsage()?.tokens ?? state.maxContextTokens;
    const ctxK = used ? `${(used / 1000).toFixed(1)}k` : "0k";
    const verifyLabel = state.unverifiedEdits
      ? "unverified"
      : state.verificationRuns.some((v) => v.passed)
        ? "verified"
        : "clean";
    const blocks = state.blockedCalls.length;
    ctx.ui.setStatus(
      "local-guard",
      `9B Guard[${guardMode}] | blocks:${blocks} | ctx:${ctxK} | ${verifyLabel}`,
    );
  }

  function recordBlock(ctx: ExtensionContext, toolName: string, rule: string, detail: string, reason: string) {
    const s = ensureState(ctx);
    s.blockedCalls.push({
      timestamp: new Date().toISOString(),
      toolName,
      rule,
      detail: detail.slice(0, 240),
      reason,
    });
    persistState(s);
    updateStatus(ctx);
    if (ctx.hasUI) {
      ctx.ui.notify(`local-guard blocked ${toolName} [${rule}]`, "warning");
    }
  }

  pi.on("session_start", async (_event, ctx) => {
    const s = ensureState(ctx);
    persistState(s);
    updateStatus(ctx);
  });

  // Trim unrelated global skills (~/.agents/skills) so 9B keeps a lean Turn-1 prompt.
  pi.on("before_agent_start", async (event, ctx) => {
    if (event.messageType === "user") {
      lastUserPrompt = extractTextFromPrompt(event.prompt);
    }
    const opts = event.systemPromptOptions;
    if (opts?.skills && Array.isArray(opts.skills)) {
      const allowedRoots = [
        normalizePath(path.join(localRoot, "skills")),
        normalizePath(path.join(ctx.cwd, ".pi", "skills")),
      ];
      opts.skills = opts.skills.filter((skill: { filePath?: string; location?: string }) => {
        const loc = skill.filePath || skill.location;
        if (!loc) return false;
        const norm = normalizePath(loc);
        return allowedRoots.some((root) => norm.startsWith(root));
      });
    }
  });

  pi.on("tool_call", async (event, ctx) => {
    const s = ensureState(ctx);
    s.toolCounts[event.toolName] = (s.toolCounts[event.toolName] ?? 0) + 1;

    // 1. Read-only filesystem tools: workspace jail + sensitive path block
    if (
      isToolCallEventType("read", event) ||
      isToolCallEventType("grep", event) ||
      isToolCallEventType("find", event) ||
      isToolCallEventType("ls", event)
    ) {
      const rawPath = (event.input as { path?: string }).path;
      const absPath = resolveToolPath(rawPath, ctx.cwd);

      if (SENSITIVE_READ_RE.test(absPath)) {
        const reason = `Blocked: reading sensitive/credential path '${absPath}' is forbidden.`;
        recordBlock(ctx, event.toolName, "sensitive-read", absPath, reason);
        return { block: true, reason };
      }

      const insideWorkspace = isInsideDir(absPath, ctx.cwd);
      const insideLocalConfig = isInsideDir(absPath, localRoot) && !isInsideDir(absPath, telemetryDir);
      if (process.env.PI_LOCAL_ALLOW_OUTSIDE_CWD !== "1" && !insideWorkspace && !insideLocalConfig) {
        const reason = `Blocked: cannot inspect paths outside workspace (${ctx.cwd}). Target: ${absPath}`;
        recordBlock(ctx, event.toolName, "read-outside-workspace", absPath, reason);
        return { block: true, reason };
      }

      persistState(s);
      return;
    }

    // 2. Shell tool: Layer A hard denylist + Layer B strict allowlist (confirm in TUI, block headless)
    if (isToolCallEventType("bash", event)) {
      const command = event.input.command ?? "";
      s.bashCommands += 1;

      const hardBlock = checkHardBlockedBash(command);
      if (hardBlock) {
        recordBlock(ctx, "bash", hardBlock.rule, command, hardBlock.reason);
        return { block: true, reason: hardBlock.reason };
      }

      if (guardMode === "allowlist" && process.env.PI_LOCAL_ALLOW_UNLISTED_BASH !== "1") {
        const allowCheck = checkBashAllowlist(command, ctx.cwd);
        if (!allowCheck.allowed) {
          if (ctx.mode === "tui" && ctx.hasUI) {
            const ok = await ctx.ui.confirm(
              "Local Guard — Unlisted bash command",
              `Reason: ${allowCheck.reason}\n\nAllow qwen3.5:9b to run:\n${command.slice(0, 360)}`,
            );
            if (!ok) {
              const reason = `Blocked: user declined unlisted bash command (${allowCheck.reason}).`;
              recordBlock(ctx, "bash", "bash-allowlist-denied", command, reason);
              return { block: true, reason };
            }
          } else {
            const reason =
              `Blocked by strict bash allowlist (${allowCheck.reason}). ` +
              `Only safe inspection, explicit git, and standard test/lint/build commands auto-run without confirmation. ` +
              `Use built-in read/edit/write/grep/find/ls tools for file operations.`;
            recordBlock(ctx, "bash", "bash-allowlist", command, reason);
            return { block: true, reason };
          }
        }
      }

      if (VERIFY_CMD_RE.test(command)) {
        pendingVerifyCommands.set(event.toolCallId, command);
      }
      persistState(s);
      return;
    }

    // 3. Write / Edit tools: strict workspace jail + anti-sprawl + secret scan
    if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
      const rawPath = event.input.path ?? "";
      const absPath = resolveToolPath(rawPath, ctx.cwd);
      const base = path.basename(absPath);
      const baseNoExt = base.split(".")[0].toLowerCase();

      if (process.env.PI_LOCAL_ALLOW_OUTSIDE_CWD !== "1" && !isInsideDir(absPath, ctx.cwd)) {
        const reason = `Blocked: cannot modify files outside workspace (${ctx.cwd}). Target: ${absPath}`;
        recordBlock(ctx, event.toolName, "outside-workspace", absPath, reason);
        return { block: true, reason };
      }

      const relParts = path.relative(ctx.cwd, absPath).split(path.sep);
      if (relParts.includes(".git")) {
        const reason = "Blocked: direct edits inside .git/ are forbidden.";
        recordBlock(ctx, event.toolName, "git-internals", absPath, reason);
        return { block: true, reason };
      }

      if (RESERVED_WIN_NAMES.has(baseNoExt)) {
        const reason = `Blocked: '${base}' is a Windows reserved device name and breaks git/filesystem tools.`;
        recordBlock(ctx, event.toolName, "windows-reserved-name", absPath, reason);
        return { block: true, reason };
      }

      if (isToolCallEventType("write", event)) {
        const exists = fs.existsSync(absPath);
        const explicitlyMentioned = lastUserPrompt.includes(base.toLowerCase());

        if (!exists && SPRAWL_DOC_RE.test(base) && !explicitlyMentioned) {
          const reason = `Blocked: do not create unsolicited status/plan/summary doc '${base}'. Put concise status updates in your chat reply instead.`;
          recordBlock(ctx, "write", "markdown-sprawl", absPath, reason);
          return { block: true, reason };
        }

        if (!exists && !explicitlyMentioned) {
          const dupMatch = DUP_SCRIPT_RE.exec(base);
          if (dupMatch) {
            const origCandidate = path.join(path.dirname(absPath), `${dupMatch[1]}${dupMatch[3]}`);
            if (fs.existsSync(origCandidate)) {
              const reason = `Blocked: '${base}' looks like a duplicate copy of existing '${path.basename(origCandidate)}'. Edit the existing file in place with 'edit' instead.`;
              recordBlock(ctx, "write", "duplicate-script-sprawl", absPath, reason);
              return { block: true, reason };
            }
          }
        }

        const content = event.input.content ?? "";
        for (const pat of SECRET_PATTERNS) {
          if (pat.re.test(content)) {
            const reason = `Blocked: detected potential secret (${pat.name}) in write content.`;
            recordBlock(ctx, "write", `secret-leak:${pat.name}`, absPath, reason);
            return { block: true, reason };
          }
        }

        const rel = path.relative(ctx.cwd, absPath).replace(/\\/g, "/");
        if (!exists && !s.filesCreated.includes(rel)) s.filesCreated.push(rel);
        if (!s.filesEdited.includes(rel)) s.filesEdited.push(rel);
      } else {
        const edits = event.input.edits ?? [];
        for (const item of edits) {
          for (const pat of SECRET_PATTERNS) {
            if (pat.re.test(item.newText ?? "")) {
              const reason = `Blocked: detected potential secret (${pat.name}) in edit replacement.`;
              recordBlock(ctx, "edit", `secret-leak:${pat.name}`, absPath, reason);
              return { block: true, reason };
            }
          }
        }
        const rel = path.relative(ctx.cwd, absPath).replace(/\\/g, "/");
        if (!s.filesEdited.includes(rel)) s.filesEdited.push(rel);
      }

      s.unverifiedEdits = true;
      s.lastEditAt = new Date().toISOString();
      persistState(s);
      updateStatus(ctx);
      return;
    }

    persistState(s);
  });

  pi.on("tool_execution_end", async (event, ctx) => {
    const s = ensureState(ctx);
    if (event.toolName === "bash") {
      if (event.isError) s.bashErrors += 1;
      const verifyCmd = pendingVerifyCommands.get(event.toolCallId);
      if (verifyCmd) {
        pendingVerifyCommands.delete(event.toolCallId);
        const passed = !event.isError;
        s.verificationRuns.push({
          timestamp: new Date().toISOString(),
          command: verifyCmd.slice(0, 200),
          passed,
          durationMs: event.durationMs,
        });
        if (passed) {
          s.unverifiedEdits = false;
          s.lastVerifyPassAt = new Date().toISOString();
        }
      }
      persistState(s);
      updateStatus(ctx);
    }
  });

  pi.on("turn_end", async (event, ctx) => {
    const s = ensureState(ctx);
    if (event.message?.role === "assistant") {
      s.turns += 1;
      const usage = event.message.usage;
      if (usage) {
        const ctxTokens = (usage.input ?? 0) + (usage.cacheRead ?? 0);
        if (s.firstTurnInputTokens === null && ctxTokens > 0) {
          s.firstTurnInputTokens = ctxTokens;
        }
        if (ctxTokens > s.maxContextTokens) {
          s.maxContextTokens = ctxTokens;
        }
        s.totalOutputTokens += usage.output ?? 0;
      }
      if (typeof event.message.durationMs === "number") {
        s.totalDurationMs += event.message.durationMs;
      }
      persistState(s);
      updateStatus(ctx);
    }
  });

  pi.registerCommand("guard", {
    description: "Inspect or toggle local-guard bash mode (allowlist | denylist)",
    handler: async (args, ctx) => {
      const arg = (args || "").trim().toLowerCase();
      if (arg === "allowlist" || arg === "denylist") {
        guardMode = arg;
        const s = ensureState(ctx);
        persistState(s);
        updateStatus(ctx);
        ctx.ui.notify(`local-guard bash mode set to: ${guardMode}`, "info");
        return;
      }
      ctx.ui.notify(
        `local-guard bash mode: ${guardMode}\nUsage: /guard allowlist | /guard denylist`,
        "info",
      );
    },
  });

  pi.registerCommand("audit", {
    description: "Show local 9B guardrail & quality scorecard for this session",
    handler: async (_args, ctx) => {
      const s = ensureState(ctx);
      let gitLocalIdentity = "ok (untouched)";
      let gitStatusLines: string[] = [];
      try {
        const localCfg = execSync("git config --local --list", { cwd: ctx.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
        if (/^user\.(name|email)=/m.test(localCfg)) {
          gitLocalIdentity = "WARNING: local user.name/email is set in .git/config";
        }
      } catch {
        gitLocalIdentity = "n/a (not a git repo)";
      }
      try {
        const st = execSync("git status --short", { cwd: ctx.cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
        gitStatusLines = st ? st.split(/\r?\n/) : [];
      } catch {
        gitStatusLines = [];
      }

      const avgSec = s.turns > 0 ? (s.totalDurationMs / s.turns / 1000).toFixed(1) : "0.0";
      const lines = [
        `=== Local 9B Audit (${s.sessionId}) ===`,
        `Model: ${s.model} (thinking: ${s.thinkingLevel}) | Guard: ${s.guardMode}`,
        `Turns: ${s.turns} | Avg turn: ${avgSec}s | Turn-1 ctx: ${s.firstTurnInputTokens ?? 0} | Peak ctx: ${s.maxContextTokens}`,
        `Guardrail blocks: ${s.blockedCalls.length}${s.blockedCalls.length ? " (" + s.blockedCalls.map((b) => b.rule).join(", ") + ")" : ""}`,
        `Files created: ${s.filesCreated.length} | Files edited: ${s.filesEdited.length}`,
        `Verification runs: ${s.verificationRuns.length} (passed: ${s.verificationRuns.filter((v) => v.passed).length}) | Unverified edits: ${s.unverifiedEdits}`,
        `Git local identity: ${gitLocalIdentity}`,
        `Git dirty files: ${gitStatusLines.length}`,
        `Telemetry: ${path.join(telemetryDir, `${s.sessionId}.json`)}`,
      ];
      ctx.ui.notify(lines.join("\n"), s.blockedCalls.length > 0 || s.unverifiedEdits ? "warning" : "info");
    },
  });
}
