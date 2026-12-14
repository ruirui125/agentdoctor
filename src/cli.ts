#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  PACKAGE_VERSION,
  computeHealthScore,
  initAgentGitignore,
  runDoctorCheck,
  runUsageAudit,
} from "./doctor.js";
import { formatSarif } from "./formatters/sarif.js";
import { formatTerminalReport } from "./formatters/terminal.js";
import { runSecurityScan } from "./scanners/security.js";
import { SEVERITY_ORDER, type DoctorReport, type Severity } from "./types.js";

type Command = "check" | "security" | "usage" | "init-ignore";

interface ParsedArgs {
  command: Command;
  positionalPath?: string;
  includeGlobal: boolean;
  json: boolean;
  sarif: boolean;
  failOn?: Severity;
  days: number;
  agent: "all" | "codex" | "claude";
  codexDir?: string;
  claudeDir?: string;
  homeDir?: string;
  write: boolean;
  noColor: boolean;
  help: boolean;
  version: boolean;
}

const HELP_TEXT = `agentdoctor v${PACKAGE_VERSION} — Local doctor, security scanner & token/cache auditor for coding agents

Usage:
  agentdoctor [check] [path] [options]      Run both security scan and usage audit (default)
  agentdoctor security [path] [options]     Scan agent configs & MCP definitions for leaks/risks
  agentdoctor usage [options]               Audit Codex CLI & Claude Code tokens, cache & rate limits
  agentdoctor init-ignore [path] [--write]  Preview or append safe agent entries to .gitignore

Options:
  --global                 Also scan ~/.codex, ~/.claude, ~/.gemini global configs
  --json                   Output structured JSON
  --sarif                  Output SARIF 2.1.0 (for GitHub Code Scanning, security/check)
  --fail-on <severity>     Exit with code 1 if findings >= critical|high|medium|low
  --days <N>               Lookback window in days for usage logs (default: 30)
  --agent <name>           Filter usage audit: all | codex | claude (default: all)
  --codex-dir <dir>        Override Codex data directory
  --claude-dir <dir>       Override Claude data directory
  --home-dir <dir>         Override home directory for --global scan
  --write                  Write changes in init-ignore (dry-run by default)
  --no-color               Disable ANSI terminal colors
  -h, --help               Show this help text
  -v, --version            Show version
`;

function isValidSeverity(v: string): v is Severity {
  return v === "critical" || v === "high" || v === "medium" || v === "low" || v === "info";
}

function parseCliArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    command: "check",
    includeGlobal: false,
    json: false,
    sarif: false,
    days: 30,
    agent: "all",
    write: false,
    noColor: Boolean(process.env.NO_COLOR),
    help: false,
    version: false,
  };

  let idx = 0;
  const first = argv[0];
  if (
    first === "check" ||
    first === "security" ||
    first === "usage" ||
    first === "init-ignore"
  ) {
    args.command = first;
    idx = 1;
  }

  for (; idx < argv.length; idx++) {
    const cur = argv[idx];
    if (!cur) continue;

    if (cur === "-h" || cur === "--help") {
      args.help = true;
    } else if (cur === "-v" || cur === "--version") {
      args.version = true;
    } else if (cur === "--global") {
      args.includeGlobal = true;
    } else if (cur === "--json") {
      args.json = true;
    } else if (cur === "--sarif") {
      args.sarif = true;
    } else if (cur === "--write") {
      args.write = true;
    } else if (cur === "--no-color") {
      args.noColor = true;
    } else if (cur === "--fail-on") {
      const val = argv[++idx] ?? "";
      if (!isValidSeverity(val)) {
        throw new Error(`Invalid --fail-on severity: "${val}"`);
      }
      args.failOn = val;
    } else if (cur === "--days") {
      const n = Number(argv[++idx]);
      if (!Number.isFinite(n) || n < 1) {
        throw new Error(`Invalid --days value`);
      }
      args.days = Math.floor(n);
    } else if (cur === "--agent") {
      const val = argv[++idx];
      if (val !== "all" && val !== "codex" && val !== "claude") {
        throw new Error(`Invalid --agent value: "${val ?? ""}"`);
      }
      args.agent = val;
    } else if (cur === "--codex-dir") {
      const val = argv[++idx];
      if (!val) throw new Error("Missing value for --codex-dir");
      args.codexDir = val;
    } else if (cur === "--claude-dir") {
      const val = argv[++idx];
      if (!val) throw new Error("Missing value for --claude-dir");
      args.claudeDir = val;
    } else if (cur === "--home-dir") {
      const val = argv[++idx];
      if (!val) throw new Error("Missing value for --home-dir");
      args.homeDir = val;
    } else if (cur.startsWith("-")) {
      throw new Error(`Unknown option: ${cur}`);
    } else if (!args.positionalPath) {
      args.positionalPath = cur;
    } else {
      throw new Error(`Unexpected positional argument: ${cur}`);
    }
  }

  return args;
}

function shouldFail(
  threshold: Severity | undefined,
  findings: ReadonlyArray<{ severity: Severity }>
): boolean {
  if (!threshold) return false;
  const minRank = SEVERITY_ORDER[threshold];
  return findings.some((f) => SEVERITY_ORDER[f.severity] >= minRank);
}

export async function runCli(argv: string[]): Promise<number> {
  let args: ParsedArgs;
  try {
    args = parseCliArgs(argv);
  } catch (err) {
    process.stderr.write(`Error: ${(err as Error).message}\n`);
    return 2;
  }

  if (args.help) {
    process.stdout.write(HELP_TEXT);
    return 0;
  }

  if (args.version) {
    process.stdout.write(`${PACKAGE_VERSION}\n`);
    return 0;
  }

  const targetPath = args.positionalPath ?? process.cwd();

  if (args.command === "init-ignore") {
    const res = initAgentGitignore(targetPath, args.write);
    if (args.json) {
      process.stdout.write(`${JSON.stringify(res, null, 2)}\n`);
      return 0;
    }
    if (res.addedEntries.length === 0) {
      process.stdout.write(`All recommended agent patterns are already in ${res.gitignorePath}\n`);
      return 0;
    }
    if (res.written) {
      process.stdout.write(
        `Added ${res.addedEntries.length} pattern(s) to ${res.gitignorePath}: ${res.addedEntries.join(", ")}\n`
      );
    } else {
      process.stdout.write(
        `Dry run for ${res.gitignorePath}. Missing patterns: ${res.addedEntries.join(", ")}\nRe-run with --write to append.\n`
      );
    }
    return 0;
  }

  if (args.command === "security") {
    const secOpt: { targetPath?: string; includeGlobal?: boolean; homeDir?: string } = {
      targetPath,
      includeGlobal: args.includeGlobal,
    };
    if (args.homeDir !== undefined) secOpt.homeDir = args.homeDir;
    const security = await runSecurityScan(secOpt);

    if (args.sarif) {
      process.stdout.write(`${formatSarif(security, PACKAGE_VERSION)}\n`);
      return shouldFail(args.failOn, security.findings) ? 1 : 0;
    }

    const { score, grade } = computeHealthScore(security, undefined);
    const report: DoctorReport = {
      version: PACKAGE_VERSION,
      generatedAt: new Date().toISOString(),
      healthScore: score,
      grade,
      security,
    };

    if (args.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(
        `${formatTerminalReport(report, !args.noColor && Boolean(process.stdout.isTTY))}\n`
      );
    }
    return shouldFail(args.failOn, security.findings) ? 1 : 0;
  }

  if (args.command === "usage") {
    const usageOpt: {
      days?: number;
      agent?: "all" | "codex" | "claude";
      codexDir?: string;
      claudeDir?: string;
    } = {
      days: args.days,
      agent: args.agent,
    };
    if (args.codexDir !== undefined) usageOpt.codexDir = args.codexDir;
    if (args.claudeDir !== undefined) usageOpt.claudeDir = args.claudeDir;
    const usage = await runUsageAudit(usageOpt);
    const { score, grade } = computeHealthScore(undefined, usage);
    const report: DoctorReport = {
      version: PACKAGE_VERSION,
      generatedAt: new Date().toISOString(),
      healthScore: score,
      grade,
      usage,
    };

    if (args.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(
        `${formatTerminalReport(report, !args.noColor && Boolean(process.stdout.isTTY))}\n`
      );
    }
    return 0;
  }

  // Default: check
  const checkOpt: {
    targetPath?: string;
    includeGlobal?: boolean;
    homeDir?: string;
    days?: number;
    agent?: "all" | "codex" | "claude";
    codexDir?: string;
    claudeDir?: string;
  } = {
    targetPath,
    includeGlobal: args.includeGlobal,
    days: args.days,
    agent: args.agent,
  };
  if (args.homeDir !== undefined) checkOpt.homeDir = args.homeDir;
  if (args.codexDir !== undefined) checkOpt.codexDir = args.codexDir;
  if (args.claudeDir !== undefined) checkOpt.claudeDir = args.claudeDir;

  const report = await runDoctorCheck(checkOpt);

  if (args.sarif && report.security) {
    process.stdout.write(`${formatSarif(report.security, PACKAGE_VERSION)}\n`);
    return shouldFail(args.failOn, report.security.findings) ? 1 : 0;
  }

  if (args.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(
      `${formatTerminalReport(report, !args.noColor && Boolean(process.stdout.isTTY))}\n`
    );
  }
  return report.security && shouldFail(args.failOn, report.security.findings) ? 1 : 0;
}

function isCliEntrypoint(): boolean {
  if (!process.argv[1]) return false;
  try {
    const argvReal = fs.realpathSync(path.resolve(process.argv[1]));
    const selfPath = fs.realpathSync(fileURLToPath(import.meta.url));
    return argvReal === selfPath;
  } catch {
    return false;
  }
}

if (isCliEntrypoint()) {
  runCli(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((err) => {
      process.stderr.write(`Fatal error: ${(err as Error).message}\n`);
      process.exitCode = 1;
    });
}
