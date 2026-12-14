import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redactLineSnippet, redactSecret } from "../redact.js";
import {
  SEVERITY_ORDER,
  type Finding,
  type SecurityReport,
  type Severity,
} from "../types.js";

export interface SecurityScanOptions {
  targetPath?: string;
  includeGlobal?: boolean;
  homeDir?: string;
}

interface TargetFile {
  path: string;
  scope: "repo" | "global";
  relPath: string;
}

const SECRET_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: "OpenAI API key", regex: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/g },
  { label: "Anthropic API key", regex: /\bsk-ant-(?:api\d{2}-)?[A-Za-z0-9_-]{20,}\b/g },
  { label: "API secret key (sk-...)", regex: /\bsk-[A-Za-z0-9]{20,}\b/g },
  { label: "GitHub token", regex: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{20,}\b/g },
  { label: "GitHub fine-grained PAT", regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { label: "Google API key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { label: "AWS access key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { label: "Slack token", regex: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g },
  { label: "Bearer token", regex: /Bearer\s+([A-Za-z0-9._~+/=-]{24,})/g },
];

const PLACEHOLDER_HINTS = [
  "your-",
  "your_",
  "example",
  "sample",
  "placeholder",
  "changeme",
  "replace_me",
  "xxxx",
  "000000",
  "dummy",
  "test_key",
  "fake_",
];

function isPlaceholderSecret(token: string): boolean {
  const low = token.toLowerCase();
  if (token.includes("${") || token.includes("...") || token.includes("***")) {
    return true;
  }
  if (/^(sk-(?:proj-|ant-)?)[x0*._-]+$/i.test(token)) {
    return true;
  }
  return PLACEHOLDER_HINTS.some((hint) => low.includes(hint));
}

function collectDirFiles(
  dirPath: string,
  baseRoot: string,
  scope: "repo" | "global",
  out: TargetFile[],
  maxBytes = 512 * 1024
): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === "node_modules" ||
        entry.name === ".git" ||
        entry.name === "cache" ||
        entry.name === "sessions" ||
        entry.name === "projects" ||
        entry.name === "backups" ||
        entry.name === "shell-snapshots"
      ) {
        continue;
      }
      collectDirFiles(full, baseRoot, scope, out, maxBytes);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (
        ![".json", ".toml", ".yaml", ".yml", ".md", ".txt", ".env", ""].includes(ext) &&
        !entry.name.startsWith(".")
      ) {
        continue;
      }
      try {
        const st = fs.statSync(full);
        if (st.size <= maxBytes) {
          out.push({
            path: full,
            scope,
            relPath:
              scope === "repo"
                ? path.relative(baseRoot, full) || entry.name
                : full,
          });
        }
      } catch {
        // Ignore stat failures
      }
    }
  }
}

function discoverTargetFiles(
  targetPath: string,
  includeGlobal: boolean,
  homeDir: string
): TargetFile[] {
  const files: TargetFile[] = [];
  const seen = new Set<string>();

  const pushFile = (full: string, scope: "repo" | "global"): void => {
    if (seen.has(full)) return;
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.size <= 1024 * 1024) {
        seen.add(full);
        files.push({
          path: full,
          scope,
          relPath: scope === "repo" ? path.relative(targetPath, full) || path.basename(full) : full,
        });
      }
    } catch {
      // File missing
    }
  };

  const repoDirs = [".claude", ".codex", ".cursor", ".gemini", ".opencode"];
  for (const d of repoDirs) {
    const dirFull = path.join(targetPath, d);
    if (fs.existsSync(dirFull)) {
      const tmp: TargetFile[] = [];
      collectDirFiles(dirFull, targetPath, "repo", tmp);
      for (const f of tmp) {
        if (!seen.has(f.path)) {
          seen.add(f.path);
          files.push(f);
        }
      }
    }
  }

  const repoFiles = [
    "AGENTS.md",
    "CLAUDE.md",
    "GEMINI.md",
    ".mcp.json",
    "mcp.json",
    ".cursorrules",
    ".windsurfrules",
    "opencode.json",
    "opencode.jsonc",
  ];
  for (const rf of repoFiles) {
    pushFile(path.join(targetPath, rf), "repo");
  }

  if (includeGlobal) {
    const globalCandidates = [
      path.join(homeDir, ".codex", "config.toml"),
      path.join(homeDir, ".claude", "settings.json"),
      path.join(homeDir, ".claude", "settings.local.json"),
      path.join(homeDir, ".claude.json"),
      path.join(homeDir, ".gemini", "settings.json"),
      path.join(homeDir, ".gemini", "config", "mcp_config.json"),
      path.join(homeDir, ".config", "opencode", "opencode.json"),
    ];
    for (const gf of globalCandidates) {
      pushFile(gf, "global");
    }
  }

  return files;
}

function isIgnoredByGitignore(gitignoreText: string, candidates: string[]): boolean {
  const lines = gitignoreText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  return candidates.some((pattern) => lines.includes(pattern));
}

function scanSecrets(file: TargetFile, lines: string[], findings: Finding[]): void {
  const seenMatches = new Set<string>();
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const pat of SECRET_PATTERNS) {
      pat.regex.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pat.regex.exec(line)) !== null) {
        const rawSecret = match[1] ?? match[0];
        if (!rawSecret || isPlaceholderSecret(rawSecret)) {
          continue;
        }
        const dedupeKey = `${i + 1}:${rawSecret}`;
        if (seenMatches.has(dedupeKey)) {
          continue;
        }
        seenMatches.add(dedupeKey);
        findings.push({
          ruleId: "SEC-001",
          severity: "critical",
          title: `Hardcoded ${pat.label}`,
          message: `Detected a raw ${pat.label} inside ${file.relPath}.`,
          file: file.relPath,
          line: i + 1,
          snippet: redactLineSnippet(line, rawSecret),
          remediation:
            "Remove the literal credential and reference an environment variable (e.g. ${API_KEY}) or rotate the exposed token immediately.",
          scope: file.scope,
        });
      }
    }
  }
}

function scanDangerousPermissions(
  file: TargetFile,
  lines: string[],
  findings: Finding[]
): void {
  const checks: Array<{ regex: RegExp; detail: string }> = [
    {
      regex: /["']?Bash\(\s*\*\s*\)["']?/,
      detail: "Unrestricted Bash(*) tool permission allows arbitrary shell execution without prompts.",
    },
    {
      regex: /["']dangerouslySkipPermissions["']\s*:\s*true/,
      detail: "dangerouslySkipPermissions=true disables tool confirmation safeguards.",
    },
    {
      regex: /\bapproval_policy\s*=\s*["']never["']/,
      detail: 'approval_policy = "never" executes shell commands without confirmation.',
    },
    {
      regex: /\bsandbox_mode\s*=\s*["']danger-full-access["']/,
      detail: 'sandbox_mode = "danger-full-access" disables filesystem/network isolation.',
    },
  ];

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const chk of checks) {
      if (chk.regex.test(line)) {
        findings.push({
          ruleId: "SEC-003",
          severity: "high",
          title: "Dangerous agent permission policy",
          message: chk.detail,
          file: file.relPath,
          line: i + 1,
          snippet: line.trim().slice(0, 120),
          remediation:
            'Restrict tool permissions to scoped commands (e.g. Bash(npm test:*)) and use approval_policy = "on-request" with workspace-write sandboxing.',
          scope: file.scope,
        });
      }
    }
  }
}

function scanPersonalPaths(
  file: TargetFile,
  lines: string[],
  findings: Finding[]
): void {
  if (file.scope !== "repo") return;
  if (file.relPath.endsWith(".local.json")) return;

  const pathRegex =
    /(?:\/Users\/[A-Za-z0-9._-]+|\/home\/[A-Za-z0-9._-]+|C:\\\\?Users\\\\?[A-Za-z0-9._-]+)/;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const m = pathRegex.exec(line);
    if (m) {
      findings.push({
        ruleId: "SEC-004",
        severity: "medium",
        title: "Hardcoded personal filesystem path in repository config",
        message: `Found machine-specific path prefix "${m[0]}" inside shared repo config ${file.relPath}.`,
        file: file.relPath,
        line: i + 1,
        snippet: line.trim().slice(0, 120),
        remediation:
          "Replace personal home directory paths with relative paths, $HOME, or project-root environment variables.",
        scope: file.scope,
      });
      break;
    }
  }
}

function scanMcpConfig(
  file: TargetFile,
  rawText: string,
  targetPath: string,
  findings: Finding[]
): void {
  if (!file.relPath.endsWith(".json")) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return;
  }
  const root = parsed as Record<string, unknown>;
  const mcpServers =
    (root.mcpServers as Record<string, unknown> | undefined) ??
    (root.mcp as Record<string, unknown> | undefined);
  if (!mcpServers || typeof mcpServers !== "object" || Array.isArray(mcpServers)) {
    return;
  }

  for (const [serverName, cfgUnknown] of Object.entries(mcpServers)) {
    if (!cfgUnknown || typeof cfgUnknown !== "object" || Array.isArray(cfgUnknown)) {
      continue;
    }
    const cfg = cfgUnknown as Record<string, unknown>;
    const command = typeof cfg.command === "string" ? cfg.command : undefined;
    const args = Array.isArray(cfg.args)
      ? cfg.args.filter((a): a is string => typeof a === "string")
      : [];

    if (command === "npx") {
      const hasY = args.includes("-y") || args.includes("--yes");
      const pkgArg = args.find((a) => !a.startsWith("-"));
      if (hasY && pkgArg) {
        const lastAt = pkgArg.lastIndexOf("@");
        const isPinned = lastAt > 0 && pkgArg.startsWith("@")
          ? pkgArg.slice(1).includes("@")
          : lastAt > 0;
        if (!isPinned) {
          findings.push({
            ruleId: "SEC-005",
            severity: "medium",
            title: `Unpinned npx MCP package (${serverName})`,
            message: `MCP server "${serverName}" runs unpinned "npx -y ${pkgArg}", which fetches arbitrary latest versions on startup.`,
            file: file.relPath,
            snippet: `npx ${args.join(" ")}`.slice(0, 120),
            remediation: `Pin an explicit package version (e.g. ${pkgArg}@1.0.0) in ${file.relPath}.`,
            scope: file.scope,
          });
        }
      }
    }

    if (
      command &&
      ["node", "python", "python3", "bash", "sh"].includes(path.basename(command))
    ) {
      const scriptArg = args.find(
        (a) =>
          !a.startsWith("-") &&
          !a.includes("${") &&
          (a.includes("/") || a.endsWith(".js") || a.endsWith(".mjs") || a.endsWith(".py"))
      );
      if (scriptArg) {
        const resolved = path.isAbsolute(scriptArg)
          ? scriptArg
          : path.resolve(targetPath, scriptArg);
        if (!fs.existsSync(resolved)) {
          findings.push({
            ruleId: "SEC-005",
            severity: "medium",
            title: `Broken MCP script path (${serverName})`,
            message: `MCP server "${serverName}" points to missing local file "${scriptArg}".`,
            file: file.relPath,
            snippet: `${command} ${scriptArg}`.slice(0, 120),
            remediation: "Fix the script path or remove the stale MCP server entry.",
            scope: file.scope,
          });
        }
      }
    }

    const envObj = cfg.env;
    if (envObj && typeof envObj === "object" && !Array.isArray(envObj)) {
      for (const [k, v] of Object.entries(envObj as Record<string, unknown>)) {
        if (typeof v !== "string" || v.length < 12) continue;
        if (v.includes("${") || v.startsWith("$") || isPlaceholderSecret(v)) {
          continue;
        }
        if (/(key|secret|token|password|passwd|auth)/i.test(k)) {
          findings.push({
            ruleId: "SEC-005",
            severity: "medium",
            title: `Plaintext MCP env secret (${serverName}.${k})`,
            message: `MCP server "${serverName}" defines literal credential value for env.${k}.`,
            file: file.relPath,
            snippet: `${k}=${redactSecret(v)}`,
            remediation: `Use environment interpolation (\${${k}}) instead of hardcoding secrets in config files.`,
            scope: file.scope,
          });
        }
      }
    }
  }
}

function scanRepoHygiene(
  targetPath: string,
  findings: Finding[],
  scannedCountRef: { value: number }
): void {
  const gitDir = path.join(targetPath, ".git");
  const hasGit = fs.existsSync(gitDir);
  const gitignorePath = path.join(targetPath, ".gitignore");
  let gitignoreText = "";
  if (fs.existsSync(gitignorePath)) {
    try {
      gitignoreText = fs.readFileSync(gitignorePath, "utf8");
      scannedCountRef.value += 1;
    } catch {
      gitignoreText = "";
    }
  }

  if (hasGit) {
    const sensitiveLocalFiles: Array<{
      rel: string;
      patterns: string[];
      reason: string;
    }> = [
      {
        rel: ".claude/settings.local.json",
        patterns: [".claude/settings.local.json", "*.local.json", ".claude/"],
        reason: "Local Claude Code permission & command allowlists should stay untracked.",
      },
      {
        rel: ".codex/auth.json",
        patterns: [".codex/auth.json", ".codex/", "auth.json"],
        reason: "Codex CLI OAuth/API credentials must never be committed to Git.",
      },
      {
        rel: ".mcp.json",
        patterns: [".mcp.json", "*mcp*.json"],
        reason: ".mcp.json may hold machine-specific paths or server environment secrets.",
      },
    ];

    for (const item of sensitiveLocalFiles) {
      const full = path.join(targetPath, item.rel);
      if (fs.existsSync(full) && !isIgnoredByGitignore(gitignoreText, item.patterns)) {
        findings.push({
          ruleId: "SEC-002",
          severity: "high",
          title: `Untracked sensitive agent file missing from .gitignore (${item.rel})`,
          message: `${item.rel} exists in this Git repository and is not listed in .gitignore. ${item.reason}`,
          file: item.rel,
          remediation: `Add "${item.rel}" to .gitignore (or run "agentdoctor init-ignore --write").`,
          scope: "repo",
        });
      }
    }
  }

  const instructionFiles = ["AGENTS.md", "CLAUDE.md", "GEMINI.md"];
  for (const name of instructionFiles) {
    const full = path.join(targetPath, name);
    try {
      const st = fs.statSync(full);
      if (st.isFile() && st.size > 20 * 1024) {
        findings.push({
          ruleId: "SEC-006",
          severity: "low",
          title: `Large agent instruction file (${name})`,
          message: `${name} is ${(st.size / 1024).toFixed(1)} KB (> 20 KB), increasing prompt token burn on every turn.`,
          file: name,
          remediation:
            "Split detailed reference docs into on-demand files and keep the root instruction file concise.",
          scope: "repo",
        });
      }
    } catch {
      // File missing
    }
  }
}

/**
 * Runs deterministic security and hygiene checks against a repository and optional global agent configs.
 */
export async function runSecurityScan(
  options: SecurityScanOptions = {}
): Promise<SecurityReport> {
  const targetPath = path.resolve(options.targetPath ?? process.cwd());
  const includeGlobal = options.includeGlobal ?? false;
  const homeDir = options.homeDir ?? os.homedir();

  const files = discoverTargetFiles(targetPath, includeGlobal, homeDir);
  const findings: Finding[] = [];
  const scannedCountRef = { value: files.length };

  for (const file of files) {
    let content = "";
    try {
      content = await fs.promises.readFile(file.path, "utf8");
    } catch {
      continue;
    }
    const lines = content.split(/\r?\n/);
    scanSecrets(file, lines, findings);
    scanDangerousPermissions(file, lines, findings);
    scanPersonalPaths(file, lines, findings);
    scanMcpConfig(file, content, targetPath, findings);
  }

  scanRepoHygiene(targetPath, findings, scannedCountRef);

  findings.sort((a, b) => {
    const sevDiff = SEVERITY_ORDER[b.severity] - SEVERITY_ORDER[a.severity];
    if (sevDiff !== 0) return sevDiff;
    return a.file.localeCompare(b.file);
  });

  const countsBySeverity: Record<Severity, number> = {
    critical: 0,
    high: 0,
    medium: 0,
    low: 0,
    info: 0,
  };
  for (const f of findings) {
    countsBySeverity[f.severity] += 1;
  }

  return {
    scannedFiles: scannedCountRef.value,
    targetPath,
    includeGlobal,
    findings,
    countsBySeverity,
  };
}
