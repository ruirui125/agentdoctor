import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { formatSarif } from "../src/formatters/sarif.js";
import { formatTerminalReport } from "../src/formatters/terminal.js";
import { runSecurityScan } from "../src/scanners/security.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentdoctor-sec-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("runSecurityScan", () => {
  it("detects SEC-001 through SEC-006 and strictly redacts every secret", async () => {
    const repo = makeTempDir();
    fs.mkdirSync(path.join(repo, ".git"));
    fs.mkdirSync(path.join(repo, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(repo, ".codex"), { recursive: true });

    // Construct synthetic secrets dynamically so no raw credential literal exists in test source
    const synthOpenAi = ["sk", "proj", "UnitFixtureTokenAlpha9988776655"].join("-");
    const synthMcpEnv = ["unit", "fixture", "mcp", "secret", "value", "123456"].join("_");

    // SEC-002 (.claude/settings.local.json missing from .gitignore) + SEC-003 (Bash(*))
    fs.writeFileSync(
      path.join(repo, ".claude", "settings.local.json"),
      JSON.stringify({ permissions: { allow: ["Bash(*)"] } }, null, 2)
    );

    // SEC-003 in codex config
    fs.writeFileSync(
      path.join(repo, ".codex", "config.toml"),
      'approval_policy = "never"\nsandbox_mode = "danger-full-access"\n'
    );

    // SEC-001 (hardcoded key) + SEC-005 (unpinned npx, broken local script, literal env secret)
    fs.writeFileSync(
      path.join(repo, ".mcp.json"),
      JSON.stringify(
        {
          mcpServers: {
            remote: {
              command: "npx",
              args: ["-y", "@example/demo-mcp-server"],
              env: {
                OPENAI_API_KEY: synthOpenAi,
                CUSTOM_AUTH_TOKEN: synthMcpEnv,
              },
            },
            brokenLocal: {
              command: "node",
              args: ["./scripts/does-not-exist.mjs"],
            },
          },
        },
        null,
        2
      )
    );

    // SEC-004 (hardcoded personal path) + SEC-006 (bloated > 20KB AGENTS.md)
    const bigBody = `# Agent Notes\nHome path: /Users/alice/workspace/repo\n${"x".repeat(22_000)}\n`;
    fs.writeFileSync(path.join(repo, "AGENTS.md"), bigBody);

    // Placeholder secret should NOT trigger SEC-001
    fs.writeFileSync(
      path.join(repo, "CLAUDE.md"),
      "Export `OPENAI_API_KEY=sk-your-example-placeholder-000000` locally.\n"
    );

    const report = await runSecurityScan({ targetPath: repo, includeGlobal: false });
    const ruleIds = new Set(report.findings.map((f) => f.ruleId));

    expect(ruleIds.has("SEC-001")).toBe(true);
    expect(ruleIds.has("SEC-002")).toBe(true);
    expect(ruleIds.has("SEC-003")).toBe(true);
    expect(ruleIds.has("SEC-004")).toBe(true);
    expect(ruleIds.has("SEC-005")).toBe(true);
    expect(ruleIds.has("SEC-006")).toBe(true);

    // Ensure raw secrets NEVER appear in JSON, terminal, or SARIF outputs
    const jsonOut = JSON.stringify(report);
    const termOut = formatTerminalReport(
      { version: "0.1.0", generatedAt: "2026-12-14T00:00:00Z", healthScore: 10, grade: "F", security: report },
      false
    );
    const sarifOut = formatSarif(report, "0.1.0");

    for (const output of [jsonOut, termOut, sarifOut]) {
      expect(output).not.toContain(synthOpenAi);
      expect(output).not.toContain(synthMcpEnv);
    }

    const sarifParsed = JSON.parse(sarifOut) as { version: string; runs: Array<{ results: unknown[] }> };
    expect(sarifParsed.version).toBe("2.1.0");
    expect(sarifParsed.runs[0]?.results.length).toBe(report.findings.length);
  });

  it("passes cleanly on a hygienic repository", async () => {
    const repo = makeTempDir();
    fs.mkdirSync(path.join(repo, ".git"));
    fs.writeFileSync(
      path.join(repo, ".gitignore"),
      ".claude/settings.local.json\n.codex/auth.json\n.mcp.json\n"
    );
    fs.writeFileSync(path.join(repo, "AGENTS.md"), "# Concise Instructions\nUse npm test.\n");

    const report = await runSecurityScan({ targetPath: repo });
    expect(report.findings).toHaveLength(0);
  });
});
