import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { estimateCostUsd } from "../pricing.js";
import type { AgentUsageSummary, SessionUsage } from "../types.js";
import {
  asNumber,
  asRecord,
  asString,
  findFilesRecursive,
  streamJsonlFile,
} from "./common.js";

export interface ClaudeParseOptions {
  claudeDir?: string;
  sinceMs?: number;
}

export interface ClaudeParseResult {
  summary: AgentUsageSummary;
  sessions: SessionUsage[];
}

interface ClaudeTurnUsage {
  model: string;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  thinking: number;
}

function defaultClaudeProjectsDir(customBaseDir?: string): string {
  const base = customBaseDir ?? path.join(os.homedir(), ".claude");
  const projectsCandidate = path.join(base, "projects");
  if (fs.existsSync(projectsCandidate)) {
    return projectsCandidate;
  }
  return base;
}

/**
 * Parses Claude Code project JSONL transcripts, deduplicating streaming chunks by message.id
 * and detecting prompt prefix cache breaks via api-request shapeHash mutations or cache-write spikes.
 */
export async function parseClaudeUsage(
  options: ClaudeParseOptions = {}
): Promise<ClaudeParseResult> {
  const targetDir = defaultClaudeProjectsDir(options.claudeDir);
  const exists = fs.existsSync(targetDir);

  if (!exists) {
    return {
      summary: {
        agent: "claude",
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
    let startedAt: string | undefined;
    let lastActivityAt: string | undefined;

    // Deduplicate streaming content chunks that share the same message.id
    const turnsByMsgId = new Map<string, ClaudeTurnUsage>();
    const unkeyedTurns: ClaudeTurnUsage[] = [];
    let lastShapeHash: string | undefined;
    let shapeBreakCount = 0;

    const parseErrors = await streamJsonlFile(filePath, (rec) => {
      const ts = asString(rec.timestamp);
      if (ts) {
        if (!startedAt) startedAt = ts;
        lastActivityAt = ts;
      }
      sessionId = asString(rec.sessionId) ?? sessionId;
      cwd = asString(rec.cwd) ?? cwd;

      const type = asString(rec.type);
      if (type === "api-request") {
        const shapeHash = asString(rec.shapeHash);
        if (shapeHash) {
          if (lastShapeHash !== undefined && lastShapeHash !== shapeHash) {
            shapeBreakCount += 1;
          }
          lastShapeHash = shapeHash;
        }
        return;
      }

      if (type === "assistant") {
        const msg = asRecord(rec.message);
        if (!msg) return;
        const usage = asRecord(msg.usage);
        if (!usage) return;

        const rawModel = asString(msg.model);
        const msgModel =
          rawModel && rawModel !== "<synthetic>" ? rawModel : model;
        if (msgModel !== "unknown") model = msgModel;

        const input = Math.max(0, asNumber(usage.input_tokens));
        const cacheRead = Math.max(0, asNumber(usage.cache_read_input_tokens));
        const cacheWrite = Math.max(0, asNumber(usage.cache_creation_input_tokens));
        const output = Math.max(0, asNumber(usage.output_tokens));
        const outDetails = asRecord(usage.output_tokens_details);
        const thinking = outDetails ? Math.max(0, asNumber(outDetails.thinking_tokens)) : 0;

        const turn: ClaudeTurnUsage = {
          model: msgModel,
          input,
          cacheRead,
          cacheWrite,
          output,
          thinking,
        };

        const msgId = asString(msg.id);
        if (msgId) {
          const existing = turnsByMsgId.get(msgId);
          if (!existing || output >= existing.output) {
            turnsByMsgId.set(msgId, turn);
          }
        } else {
          unkeyedTurns.push(turn);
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

    const allTurns = [...turnsByMsgId.values(), ...unkeyedTurns];
    if (allTurns.length === 0) {
      continue;
    }

    let uncachedInput = 0;
    let cacheReadTokens = 0;
    let cacheWriteTokens = 0;
    let outputTokens = 0;
    let thinkingTokens = 0;
    let estimatedCostUsd = 0;
    let writeSpikeBreaks = 0;
    let hadWarmCache = false;

    for (const t of allTurns) {
      uncachedInput += t.input;
      cacheReadTokens += t.cacheRead;
      cacheWriteTokens += t.cacheWrite;
      outputTokens += t.output;
      thinkingTokens += t.thinking;

      if (hadWarmCache && t.cacheWrite > 10_000 && t.cacheWrite > t.cacheRead) {
        writeSpikeBreaks += 1;
      }
      if (t.cacheRead >= 5_000) {
        hadWarmCache = true;
      }

      estimatedCostUsd += estimateCostUsd({
        model: t.model,
        uncachedInputTokens: t.input,
        cachedInputTokens: t.cacheRead,
        cacheWriteTokens: t.cacheWrite,
        outputTokens: t.output,
      });
    }

    const totalPrompt = uncachedInput + cacheReadTokens + cacheWriteTokens;
    const totalTokens = totalPrompt + outputTokens;
    const cacheHitRate =
      totalPrompt > 0 ? Math.min(1, cacheReadTokens / totalPrompt) : 0;
    const cacheBreaks = Math.max(shapeBreakCount, writeSpikeBreaks);

    const session: SessionUsage = {
      agent: "claude",
      sessionId,
      filePath,
      model,
      turns: allTurns.length,
      inputTokens: totalPrompt,
      cachedInputTokens: cacheReadTokens,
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

  return {
    summary: {
      agent: "claude",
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
    },
    sessions,
  };
}
