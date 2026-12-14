import fs from "node:fs";
import path from "node:path";
import { parseClaudeUsage } from "./parsers/claude.js";
import { parseCodexUsage } from "./parsers/codex.js";
import { runSecurityScan } from "./scanners/security.js";
import type {
  AgentUsageSummary,
  DoctorReport,
  SecurityReport,
  SessionUsage,
  UsageReport,
} from "./types.js";

export const PACKAGE_VERSION = "0.1.0";

export interface UsageAuditOptions {
  days?: number;
  agent?: "all" | "codex" | "claude";
  codexDir?: string;
  claudeDir?: string;
  nowMs?: number;
}

export interface DoctorCheckOptions {
  targetPath?: string;
  includeGlobal?: boolean;
  homeDir?: string;
  days?: number;
  agent?: "all" | "codex" | "claude";
  codexDir?: string;
  claudeDir?: string;
  nowMs?: number;
}

/**
 * Runs local token and prompt-cache usage audit across Codex CLI and Claude Code.
 */
export async function runUsageAudit(
  options: UsageAuditOptions = {}
): Promise<UsageReport> {
  const days = Math.max(1, Math.floor(options.days ?? 30));
  const nowMs = options.nowMs ?? Date.now();
  const sinceMs = nowMs - days * 86_400_000;
  const agentFilter = options.agent ?? "all";

  const agents: AgentUsageSummary[] = [];
  const sessions: SessionUsage[] = [];

  if (agentFilter === "all" || agentFilter === "codex") {
    const codexOpt: { codexDir?: string; sinceMs?: number } = { sinceMs };
    if (options.codexDir !== undefined) codexOpt.codexDir = options.codexDir;
    const codexRes = await parseCodexUsage(codexOpt);
    agents.push(codexRes.summary);
    sessions.push(...codexRes.sessions);
  }

  if (agentFilter === "all" || agentFilter === "claude") {
    const claudeOpt: { claudeDir?: string; sinceMs?: number } = { sinceMs };
    if (options.claudeDir !== undefined) claudeOpt.claudeDir = options.claudeDir;
    const claudeRes = await parseClaudeUsage(claudeOpt);
    agents.push(claudeRes.summary);
    sessions.push(...claudeRes.sessions);
  }

  let totalCost = 0;
  let totalTokens = 0;
  let totalInput = 0;
  let totalCached = 0;
  let totalBreaks = 0;

  for (const a of agents) {
    totalCost += a.estimatedCostUsd;
    totalTokens += a.totalTokens;
    totalInput += a.inputTokens;
    totalCached += a.cachedInputTokens;
    totalBreaks += a.cacheBreaks;
  }

  return {
    days,
    sinceIso: new Date(sinceMs).toISOString(),
    agents,
    sessions,
    totalEstimatedCostUsd: totalCost,
    totalTokens,
    overallCacheHitRate: totalInput > 0 ? Math.min(1, totalCached / totalInput) : 0,
    totalCacheBreaks: totalBreaks,
  };
}

/**
 * Computes deterministic 0-100 health score and letter grade from security & cache telemetry.
 */
export function computeHealthScore(
  security?: SecurityReport,
  usage?: UsageReport
): { score: number; grade: DoctorReport["grade"] } {
  let score = 100;

  if (security) {
    score -= security.countsBySeverity.critical * 30;
    score -= security.countsBySeverity.high * 15;
    score -= security.countsBySeverity.medium * 6;
    score -= security.countsBySeverity.low * 2;
  }

  if (usage && usage.totalTokens > 0) {
    if (usage.overallCacheHitRate < 0.3) {
      score -= 12;
    } else if (usage.overallCacheHitRate < 0.5) {
      score -= 6;
    }
    if (usage.totalCacheBreaks > 0) {
      score -= Math.min(10, usage.totalCacheBreaks * 2);
    }
  }

  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const grade: DoctorReport["grade"] =
    clamped >= 90
      ? "A"
      : clamped >= 80
        ? "B"
        : clamped >= 65
          ? "C"
          : clamped >= 50
            ? "D"
            : "F";

  return { score: clamped, grade };
}

/**
 * Runs both security hygiene scan and local usage/cache audit.
 */
export async function runDoctorCheck(
  options: DoctorCheckOptions = {}
): Promise<DoctorReport> {
  const secOpt: {
    targetPath?: string;
    includeGlobal?: boolean;
    homeDir?: string;
  } = {};
  if (options.targetPath !== undefined) secOpt.targetPath = options.targetPath;
  if (options.includeGlobal !== undefined) {
    secOpt.includeGlobal = options.includeGlobal;
  }
  if (options.homeDir !== undefined) secOpt.homeDir = options.homeDir;

  const usageOpt: UsageAuditOptions = {};
  if (options.days !== undefined) usageOpt.days = options.days;
  if (options.agent !== undefined) usageOpt.agent = options.agent;
  if (options.codexDir !== undefined) usageOpt.codexDir = options.codexDir;
  if (options.claudeDir !== undefined) usageOpt.claudeDir = options.claudeDir;
  if (options.nowMs !== undefined) usageOpt.nowMs = options.nowMs;

  const [security, usage] = await Promise.all([
    runSecurityScan(secOpt),
    runUsageAudit(usageOpt),
  ]);

  const { score, grade } = computeHealthScore(security, usage);
  return {
    version: PACKAGE_VERSION,
    generatedAt: new Date(options.nowMs ?? Date.now()).toISOString(),
    healthScore: score,
    grade,
    security,
    usage,
  };
}

const RECOMMENDED_GITIGNORE_ENTRIES = [
  ".claude/settings.local.json",
  ".codex/auth.json",
  ".mcp.json",
];

export interface InitIgnoreResult {
  gitignorePath: string;
  addedEntries: string[];
  written: boolean;
}

/**
 * Computes or applies safe .gitignore rules for local agent secrets and overrides.
 */
export function initAgentGitignore(
  targetPath: string,
  write = false
): InitIgnoreResult {
  const gitignorePath = path.join(path.resolve(targetPath), ".gitignore");
  const existing = fs.existsSync(gitignorePath)
    ? fs.readFileSync(gitignorePath, "utf8")
    : "";
  const lines = new Set(
    existing
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("#"))
  );

  const addedEntries = RECOMMENDED_GITIGNORE_ENTRIES.filter((e) => !lines.has(e));

  if (write && addedEntries.length > 0) {
    const needsNewline = existing.length > 0 && !existing.endsWith("\n");
    const block = [
      "# agentdoctor: keep local coding-agent secrets & overrides untracked",
      ...addedEntries,
      "",
    ].join("\n");
    const nextContent =
      existing + (needsNewline ? "\n" : "") + (existing.length > 0 ? "\n" : "") + block;
    fs.writeFileSync(gitignorePath, nextContent, "utf8");
  }

  return { gitignorePath, addedEntries, written: write && addedEntries.length > 0 };
}
