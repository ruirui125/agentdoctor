import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agentdoctor-cli-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function captureStdout(): { getText: () => string } {
  let buf = "";
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    buf += typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
    return true;
  });
  return { getText: () => buf };
}

describe("CLI integration", () => {
  it("prints version and help cleanly", async () => {
    const out1 = captureStdout();
    expect(await runCli(["--version"])).toBe(0);
    expect(out1.getText().trim()).toBe("0.1.0");

    const out2 = captureStdout();
    expect(await runCli(["--help"])).toBe(0);
    expect(out2.getText()).toContain("agentdoctor");
    expect(out2.getText()).toContain("init-ignore");
  });

  it("exits with code 1 when --fail-on matches finding severity and outputs valid JSON", async () => {
    const repo = makeTempDir();
    fs.mkdirSync(path.join(repo, ".codex"), { recursive: true });
    fs.writeFileSync(path.join(repo, ".codex", "config.toml"), 'approval_policy = "never"\n');

    const out = captureStdout();
    const code = await runCli(["security", repo, "--json", "--fail-on", "high"]);
    expect(code).toBe(1);

    const parsed = JSON.parse(out.getText()) as {
      security: { findings: Array<{ ruleId: string }> };
    };
    expect(parsed.security.findings.some((f) => f.ruleId === "SEC-003")).toBe(true);
  });

  it("supports init-ignore dry-run and --write idempotently", async () => {
    const repo = makeTempDir();
    const outDry = captureStdout();
    expect(await runCli(["init-ignore", repo])).toBe(0);
    expect(outDry.getText()).toContain("Dry run");
    expect(fs.existsSync(path.join(repo, ".gitignore"))).toBe(false);

    const outWrite = captureStdout();
    expect(await runCli(["init-ignore", repo, "--write"])).toBe(0);
    expect(outWrite.getText()).toContain("Added 3 pattern(s)");
    const gi = fs.readFileSync(path.join(repo, ".gitignore"), "utf8");
    expect(gi).toContain(".claude/settings.local.json");
    expect(gi).toContain(".codex/auth.json");
  });

  it("outputs valid usage JSON when pointed at isolated fixture dirs", async () => {
    const emptyCodex = makeTempDir();
    const emptyClaude = makeTempDir();
    const out = captureStdout();
    const code = await runCli([
      "usage",
      "--days",
      "7",
      "--codex-dir",
      emptyCodex,
      "--claude-dir",
      emptyClaude,
      "--json",
    ]);
    expect(code).toBe(0);
    const parsed = JSON.parse(out.getText()) as { usage: { days: number; agents: unknown[] } };
    expect(parsed.usage.days).toBe(7);
    expect(parsed.usage.agents).toHaveLength(2);
  });
});
