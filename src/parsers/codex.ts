import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { estimateCostUsd } from "../pricing.js";
import type {
  AgentUsageSummary,
  RateLimitSnapshot,
  RateLimitWindow,
  SessionUsage,
} from "../types.js";
import {
  asNumber,
  asRecord,
  asString,
  findFilesRecursive,
  streamJsonlFile,
} from "./common.js";

export interface CodexParseOptions {
  codexDir?: string;
  sinceMs?: number;
}

export interface CodexParseResult {
  summary: AgentUsageSummary;
  sessions: SessionUsage[];
}

interface RawUsageNumbers {
  input: number;
  cached: number;
  cacheWrite: number;
  output: number;
  thinking: number;
  total: number;
}

function extractUsageNumbers(obj: Record<string, unknown>): RawUsageNumbers {
  const input = Math.max(0, asNumber(obj.input_tokens));
  const cached = Math.max(0, asNumber(obj.cached_input_tokens));
  const cacheWrite = Math.max(0, asNumber(obj.cache_write_input_tokens));
  const output = Math.max(0, asNumber(obj.output_tokens));
  const thinking = Math.max(0, asNumber(obj.reasoning_output_tokens));
  const total = Math.max(0, asNumber(obj.total_tokens)) || input + output;
  return { input, cached, cacheWrite, output, thinking, total };
}

function parseRateLimitWindow(v: unknown): RateLimitWindow | undefined {
  const rec = asRecord(v);
  if (!rec) return undefined;
  const usedPercent = asNumber(rec.used_percent);
  const windowMinutes = asNumber(rec.window_minutes);
  const resetsAtEpochSeconds = asNumber(rec.resets_at);
  return { usedPercent, windowMinutes, resetsAtEpochSeconds };
}

function parseRateLimits(
  v: unknown,
  observedAt?: string
): RateLimitSnapshot | undefined {
  const rec = asRecord(v);
  if (!rec) return undefined;
  const limitId = asString(rec.limit_id) ?? "codex";
  const planType = asString(rec.plan_type);
  const primary = parseRateLimitWindow(rec.primary);
  const secondary = parseRateLimitWindow(rec.secondary);
  const rateLimitReachedType = asString(rec.rate_limit_reached_type);
  const spendControlReached =
    typeof rec.spend_control_reached === "boolean"
      ? rec.spend_control_reached
      : undefined;

  const snap: RateLimitSnapshot = { limitId };
  if (planType !== undefined) snap.planType = planType;
  if (primary !== undefined) snap.primary = primary;
  if (secondary !== undefined) snap.secondary = secondary;
  if (rateLimitReachedType !== undefined) {
    snap.rateLimitReachedType = rateLimitReachedType;
  }
  if (spendControlReached !== undefined) {
    snap.spendControlReached = spendControlReached;
  }
  if (observedAt !== undefined) snap.observedAt = observedAt;
  return snap;
}

function defaultCodexSessionsDir(customBaseDir?: string): string {
  const base = customBaseDir ?? path.join(os.homedir(), ".codex");
  const sessionsCandidate = path.join(base, "sessions");
  if (fs.existsSync(sessionsCandidate)) {
    return sessionsCandidate;
  }
  return base;
}

/**
 * Parses Codex CLI session JSONL files without double-counting cumulative snapshots.
 */
export async function parseCodexUsage(
  options: CodexParseOptions = {}
): Promise<CodexParseResult> {
  const targetDir = defaultCodexSessionsDir(options.codexDir);
  const exists = fs.existsSync(targetDir);

  if (!exists) {
    return {
      summary: {
        agent: "codex",
        directory: targetDir,
        exists: false,
        filesScanned: 0,
        parseErrors: 0,
        sessionsCount: 0,
        turns: 0,
        inputTokens: 0,
        cachedInputTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        cacheHitRate: 0,
        cacheBreaks: 0,
        estimatedCostUsd: 0,
      },
      sessions: [],
    };
  }

  const files = await findFilesRecursive(targetDir, ".jsonl");
  const sessions: SessionUsage[] = [];
  let totalParseErrors = 0;
  let latestRateLimit: RateLimitSnapshot | undefined;
  let latestRateLimitTs = -1;

  for (const filePath of files) {
    try {
      if (options.sinceMs !== undefined) {
        const stat = await fs.promises.stat(filePath);
        if (stat.mtimeMs < options.sinceMs) {
          continue;
        }
      }
    } catch {
      continue;
    }

    let sessionId = path.basename(filePath, ".jsonl");
    let cwd: string | undefined;
    let model = "unknown";
    let approvalPolicy: string | undefined;
    let startedAt: string | undefined;
    let lastActivityAt: string | undefined;

    const seenResponseIds = new Set<string>();
    const usageRecords: Array<{ model: string; usage: RawUsageNumbers }> = [];
    let legacyTotalUsage: RawUsageNumbers | undefined;
    let legacyTurns = 0;
    let cacheBreaks = 0;
    let prevCachedRatio = 0;
    let hadWarmTurn = false;

    const parseErrors = await streamJsonlFile(filePath, (rec) => {
      const ts = asString(rec.timestamp);
      if (ts) {
        if (!startedAt) startedAt = ts;
        lastActivityAt = ts;
      }

      const type = asString(rec.type);
      const payload = asRecord(rec.payload);
      if (!payload) return;

      if (type === "session_meta") {
        sessionId = asString(payload.session_id) ?? asString(payload.id) ?? sessionId;
        cwd = asString(payload.cwd) ?? cwd;
        const metaModel = asRecord(asRecord(payload.base_instructions)?.provenance);
        const m = asString(metaModel?.model);
        if (m) model = m;
        return;
      }

      if (type === "turn_context") {
        model = asString(payload.model) ?? model;
        cwd = asString(payload.cwd) ?? cwd;
        approvalPolicy = asString(payload.approval_policy) ?? approvalPolicy;
        return;
      }

      if (type === "token_usage_record") {
        const respId = asString(payload.response_id);
        if (respId && seenResponseIds.has(respId)) {
          return;
        }
        if (respId) {
          seenResponseIds.add(respId);
        }
        const recModel = asString(payload.model) ?? model;
        model = recModel;
        const usageObj = asRecord(payload.usage);
        if (usageObj) {
          const u = extractUsageNumbers(usageObj);
          usageRecords.push({ model: recModel, usage: u });
          const ratio = u.input > 0 ? Math.min(1, u.cached / u.input) : 0;
          if (hadWarmTurn && prevCachedRatio >= 0.4 && u.input >= 8000 && ratio < 0.1) {
            cacheBreaks += 1;
          }
          if (u.cached >= 4000 || ratio >= 0.3) {
            hadWarmTurn = true;
          }
          prevCachedRatio = ratio;
        }
        return;
      }

      if (type === "event_msg" && asString(payload.type) === "token_count") {
        const snap = parseRateLimits(payload.rate_limits, ts);
        if (snap) {
          const tsMs = ts ? Date.parse(ts) : 0;
          const rank = Number.isFinite(tsMs) ? tsMs : 0;
          if (rank >= latestRateLimitTs) {
            latestRateLimitTs = rank;
            latestRateLimit = snap;
          }
        }
        const info = asRecord(payload.info);
        const totalObj = info ? asRecord(info.total_token_usage) : undefined;
        if (totalObj) {
          legacyTotalUsage = extractUsageNumbers(totalObj);
          legacyTurns += 1;
        }
      }
    });

    totalParseErrors += parseErrors;

    if (options.sinceMs !== undefined && lastActivityAt) {
      const lastMs = Date.parse(lastActivityAt);
      if (Number.isFinite(lastMs) && lastMs < options.sinceMs) {
        continue;
      }
    }

    let inputTokens = 0;
    let cachedInputTokens = 0;
    let cacheWriteTokens = 0;
    let outputTokens = 0;
    let thinkingTokens = 0;
    let totalTokens = 0;
    let estimatedCostUsd = 0;
    let turns = 0;

    if (usageRecords.length > 0) {
      turns = usageRecords.length;
      for (const item of usageRecords) {
        const u = item.usage;
        inputTokens += u.input;
        cachedInputTokens += u.cached;
        cacheWriteTokens += u.cacheWrite;
        outputTokens += u.output;
        thinkingTokens += u.thinking;
        totalTokens += u.total;
        // OpenAI input_tokens includes cached_input_tokens; bill uncached remainder cleanly.
        const uncached = Math.max(0, u.input - u.cached);
        estimatedCostUsd += estimateCostUsd({
          model: item.model,
          uncachedInputTokens: uncached,
          cachedInputTokens: Math.min(u.input, u.cached),
          cacheWriteTokens: u.cacheWrite,
          outputTokens: u.output,
        });
      }
    } else if (legacyTotalUsage) {
      turns = Math.max(1, legacyTurns);
      inputTokens = legacyTotalUsage.input;
      cachedInputTokens = legacyTotalUsage.cached;
      cacheWriteTokens = legacyTotalUsage.cacheWrite;
      outputTokens = legacyTotalUsage.output;
      thinkingTokens = legacyTotalUsage.thinking;
      totalTokens = legacyTotalUsage.total;
      const uncached = Math.max(0, inputTokens - cachedInputTokens);
      estimatedCostUsd = estimateCostUsd({
        model,
        uncachedInputTokens: uncached,
        cachedInputTokens: Math.min(inputTokens, cachedInputTokens),
        cacheWriteTokens,
        outputTokens,
      });
    } else {
      continue;
    }

    const cacheHitRate =
      inputTokens > 0 ? Math.min(1, cachedInputTokens / inputTokens) : 0;

    const session: SessionUsage = {
      agent: "codex",
      sessionId,
      filePath,
      model,
      turns,
      inputTokens,
      cachedInputTokens,
      cacheWriteTokens,
      outputTokens,
      thinkingTokens,
      totalTokens,
      cacheHitRate,
      cacheBreaks,
      estimatedCostUsd,
    };
    if (cwd !== undefined) session.cwd = cwd;
    if (startedAt !== undefined) session.startedAt = startedAt;
    if (lastActivityAt !== undefined) session.lastActivityAt = lastActivityAt;
    if (approvalPolicy !== undefined) session.approvalPolicy = approvalPolicy;
    sessions.push(session);
  }

  let sumTurns = 0;
  let sumInput = 0;
  let sumCached = 0;
  let sumWrite = 0;
  let sumOutput = 0;
  let sumThinking = 0;
  let sumTotal = 0;
  let sumBreaks = 0;
  let sumCost = 0;

  for (const s of sessions) {
    sumTurns += s.turns;
    sumInput += s.inputTokens;
    sumCached += s.cachedInputTokens;
    sumWrite += s.cacheWriteTokens;
    sumOutput += s.outputTokens;
    sumThinking += s.thinkingTokens;
    sumTotal += s.totalTokens;
    sumBreaks += s.cacheBreaks;
    sumCost += s.estimatedCostUsd;
  }

  const summary: AgentUsageSummary = {
    agent: "codex",
    directory: targetDir,
    exists: true,
    filesScanned: files.length,
    parseErrors: totalParseErrors,
    sessionsCount: sessions.length,
    turns: sumTurns,
    inputTokens: sumInput,
    cachedInputTokens: sumCached,
    cacheWriteTokens: sumWrite,
    outputTokens: sumOutput,
    thinkingTokens: sumThinking,
    totalTokens: sumTotal,
    cacheHitRate: sumInput > 0 ? Math.min(1, sumCached / sumInput) : 0,
    cacheBreaks: sumBreaks,
    estimatedCostUsd: sumCost,
  };
  if (latestRateLimit !== undefined) {
    summary.latestRateLimit = latestRateLimit;
  }

  return { summary, sessions };
}
