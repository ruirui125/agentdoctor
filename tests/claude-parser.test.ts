import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parseClaudeUsage } from "../src/parsers/claude.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentdoctor-claude-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("parseClaudeUsage", () => {
  it("deduplicates streaming chunks by message.id and detects shapeHash cache breaks", async () => {
    const root = makeTempDir();
    const projDir = path.join(root, "projects", "demo-app");
    fs.mkdirSync(projDir, { recursive: true });
    const file = path.join(projDir, "session-abc.jsonl");

    const lines = [
      JSON.stringify({
        type: "api-request",
        sessionId: "sess-claude-1",
        timestamp: "2026-12-14T02:00:00.000Z",
        shapeHash: "hash_a",
      }),
      // First chunk for msg_1
      JSON.stringify({
        type: "assistant",
        sessionId: "sess-claude-1",
        cwd: "/workspace/demo-app",
        timestamp: "2026-12-14T02:00:02.000Z",
        message: {
          id: "msg_1",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 5_000,
            cache_read_input_tokens: 20_000,
            output_tokens: 50,
          },
        },
      }),
      // Final chunk for same msg_1 with higher output_tokens — must overwrite, not double-count
      JSON.stringify({
        type: "assistant",
        sessionId: "sess-claude-1",
        cwd: "/workspace/demo-app",
        timestamp: "2026-12-14T02:00:04.000Z",
        message: {
          id: "msg_1",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 100,
            cache_creation_input_tokens: 5_000,
            cache_read_input_tokens: 20_000,
            output_tokens: 200,
            output_tokens_details: { thinking_tokens: 40 },
          },
        },
      }),
      // Prefix shape mutation!
      JSON.stringify({
        type: "api-request",
        sessionId: "sess-claude-1",
        timestamp: "2026-12-14T02:01:00.000Z",
        shapeHash: "hash_b",
      }),
      JSON.stringify({
        type: "assistant",
        sessionId: "sess-claude-1",
        cwd: "/workspace/demo-app",
        timestamp: "2026-12-14T02:01:03.000Z",
        message: {
          id: "msg_2",
          model: "claude-sonnet-4-5",
          usage: {
            input_tokens: 50,
            cache_creation_input_tokens: 15_000,
            cache_read_input_tokens: 5_000,
            output_tokens: 300,
          },
        },
      }),
    ];

    fs.writeFileSync(file, `${lines.join("\n")}\n`, "utf8");

    const res = await parseClaudeUsage({ claudeDir: root });
    expect(res.summary.exists).toBe(true);
    expect(res.summary.sessionsCount).toBe(1);
    expect(res.summary.turns).toBe(2);
    // Prompt tokens = (100+5000+20000) + (50+15000+5000) = 45,150
    expect(res.summary.inputTokens).toBe(45_150);
    expect(res.summary.cachedInputTokens).toBe(25_000);
    expect(res.summary.cacheWriteTokens).toBe(20_000);
    expect(res.summary.outputTokens).toBe(500);
    expect(res.summary.thinkingTokens).toBe(40);
    expect(res.summary.cacheBreaks).toBe(1);
    expect(res.summary.cacheHitRate).toBeCloseTo(25_000 / 45_150, 4);
    expect(res.summary.estimatedCostUsd).toBeGreaterThan(0);
  });
});
