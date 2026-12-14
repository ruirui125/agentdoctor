import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseCodexUsage } from "../src/parsers/codex.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentdoctor-codex-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("parseCodexUsage", () => {
  it("parses session_meta, token_usage_record (deduped), cache breaks, and rate limits", async () => {
    const root = makeTempDir();
    const sessDir = path.join(root, "sessions", "2026", "12", "14");
    fs.mkdirSync(sessDir, { recursive: true });
    const file = path.join(sessDir, "rollout-sample.jsonl");

    const lines = [
      JSON.stringify({
        timestamp: "2026-12-14T01:00:00.000Z",
        type: "session_meta",
        payload: {
          session_id: "codex-sess-01",
          cwd: "/workspace/demo-repo",
          base_instructions: { provenance: { model: "gpt-5.3-codex" } },
        },
      }),
      JSON.stringify({
        timestamp: "2026-12-14T01:00:02.000Z",
        type: "turn_context",
        payload: {
          model: "gpt-5.3-codex",
          approval_policy: "on-request",
        },
      }),
      // Turn 1: warm cache (15k cached out of 20k input)
      JSON.stringify({
        timestamp: "2026-12-14T01:00:05.000Z",
        type: "token_usage_record",
        payload: {
          response_id: "resp_1",
          model: "gpt-5.3-codex",
          usage: {
            input_tokens: 20_000,
            cached_input_tokens: 15_000,
            cache_write_input_tokens: 0,
            output_tokens: 500,
            reasoning_output_tokens: 100,
            total_tokens: 20_500,
          },
          thread_token_usage: {
            input_tokens: 999_999,
            cached_input_tokens: 999_999,
            output_tokens: 999_999,
            total_tokens: 999_999,
          },
        },
      }),
      // Duplicate response_id should be ignored
      JSON.stringify({
        timestamp: "2026-12-14T01:00:06.000Z",
        type: "token_usage_record",
        payload: {
          response_id: "resp_1",
          model: "gpt-5.3-codex",
          usage: {
            input_tokens: 20_000,
            cached_input_tokens: 15_000,
            cache_write_input_tokens: 0,
            output_tokens: 500,
            total_tokens: 20_500,
          },
        },
      }),
      // Turn 2: cache miss spike (only 200 cached out of 10k input after warm turn -> 1 cacheBreak)
      JSON.stringify({
        timestamp: "2026-12-14T01:01:00.000Z",
        type: "token_usage_record",
        payload: {
          response_id: "resp_2",
          model: "gpt-5.3-codex",
          usage: {
            input_tokens: 10_000,
            cached_input_tokens: 200,
            cache_write_input_tokens: 0,
            output_tokens: 500,
            reasoning_output_tokens: 50,
            total_tokens: 10_500,
          },
        },
      }),
      // Malformed line tolerated gracefully
      "{not-valid-json",
      // Rate limit snapshot
      JSON.stringify({
        timestamp: "2026-12-14T01:02:00.000Z",
        type: "event_msg",
        payload: {
          type: "token_count",
          info: null,
          rate_limits: {
            limit_id: "codex",
            plan_type: "prolite",
            primary: {
              used_percent: 24.5,
              window_minutes: 10080,
              resets_at: 1797000000,
            },
          },
        },
      }),
    ];

    fs.writeFileSync(file, `${lines.join("\n")}\n`, "utf8");

    const res = await parseCodexUsage({ codexDir: root });
    expect(res.summary.exists).toBe(true);
    expect(res.summary.filesScanned).toBe(1);
    expect(res.summary.parseErrors).toBe(1);
    expect(res.summary.sessionsCount).toBe(1);
    expect(res.summary.turns).toBe(2);
    expect(res.summary.inputTokens).toBe(30_000);
    expect(res.summary.cachedInputTokens).toBe(15_200);
    expect(res.summary.outputTokens).toBe(1_000);
    expect(res.summary.totalTokens).toBe(31_000);
    expect(res.summary.cacheBreaks).toBe(1);
    expect(res.summary.cacheHitRate).toBeCloseTo(15_200 / 30_000, 4);
    expect(res.summary.estimatedCostUsd).toBeGreaterThan(0);
    expect(res.summary.latestRateLimit?.planType).toBe("prolite");
    expect(res.summary.latestRateLimit?.primary?.usedPercent).toBe(24.5);
  });

  it("returns empty summary when codexDir does not exist", async () => {
    const res = await parseCodexUsage({
      codexDir: path.join(os.tmpdir(), "nonexistent-codex-dir-999"),
    });
    expect(res.summary.exists).toBe(false);
    expect(res.sessions).toHaveLength(0);
  });
});
