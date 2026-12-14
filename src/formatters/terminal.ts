import path from "node:path";
import type {
  AgentUsageSummary,
  DoctorReport,
  Finding,
  SecurityReport,
  Severity,
  UsageReport,
} from "../types.js";

interface Style {
  bold: (s: string) => string;
  dim: (s: string) => string;
  red: (s: string) => string;
  yellow: (s: string) => string;
  cyan: (s: string) => string;
  green: (s: string) => string;
  magenta: (s: string) => string;
}

function makeStyle(useColor: boolean): Style {
  const wrap = (code: string) => (s: string) =>
    useColor ? `\x1b[${code}m${s}\x1b[0m` : s;
  return {
    bold: wrap("1"),
    dim: wrap("2"),
    red: wrap("31"),
    yellow: wrap("33"),
    cyan: wrap("36"),
    green: wrap("32"),
    magenta: wrap("35"),
  };
}

function formatNum(n: number): string {
  if (n >= 1_000_000_000) return `${(n / 1_000_000_000).toFixed(2)}B`;
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`;
  return String(Math.round(n));
}

function formatUsd(n: number): string {
  return `$${n.toFixed(2)}`;
}

function formatPct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function formatSeverityTag(sev: Severity, st: Style): string {
  const label = sev.toUpperCase().padEnd(8);
  switch (sev) {
    case "critical":
      return st.red(st.bold(label));
    case "high":
      return st.red(label);
    case "medium":
      return st.yellow(label);
    case "low":
      return st.cyan(label);
    case "info":
      return st.dim(label);
  }
}

function renderProgressBar(percent: number, width = 16): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const filled = Math.round((clamped / 100) * width);
  return `[${"#".repeat(filled)}${"-".repeat(width - filled)}]`;
}

export function renderSecuritySection(
  sec: SecurityReport,
  st: Style
): string[] {
  const lines: string[] = [];
  lines.push(
    st.bold(
      `Security & Hygiene (${sec.scannedFiles} files scanned${sec.includeGlobal ? ", +global" : ""})`
    )
  );

  if (sec.findings.length === 0) {
    lines.push(`  ${st.green("PASS")}  No security or hygiene issues detected.`);
    return lines;
  }

  for (const f of sec.findings) {
    const loc = f.line !== undefined ? `${f.file}:${f.line}` : f.file;
    lines.push(
      `  ${formatSeverityTag(f.severity, st)} ${st.bold(f.ruleId)}  ${f.title}  ${st.dim(`(${loc})`)}`
    );
    lines.push(`           ${f.message}`);
    if (f.snippet) {
      lines.push(`           ${st.dim("match:")} ${f.snippet}`);
    }
    lines.push(`           ${st.dim("fix:")}   ${f.remediation}`);
  }
  return lines;
}

function renderAgentRow(a: AgentUsageSummary, st: Style): string {
  const name = a.agent === "codex" ? "Codex CLI  " : "Claude Code";
  if (!a.exists || a.sessionsCount === 0) {
    return `  ${name}  ${st.dim(a.exists ? "0 sessions in window" : "not found")}`;
  }
  const hitStr = formatPct(a.cacheHitRate);
  const coloredHit =
    a.cacheHitRate >= 0.7
      ? st.green(hitStr)
      : a.cacheHitRate >= 0.4
        ? st.yellow(hitStr)
        : st.red(hitStr);

  const breaksStr =
    a.cacheBreaks > 0 ? st.yellow(`${a.cacheBreaks} breaks`) : st.dim("0 breaks");

  return [
    `  ${st.bold(name)}`,
    `${String(a.sessionsCount).padStart(3)} sess`,
    `${String(a.turns).padStart(4)} turns`,
    `total ${formatNum(a.totalTokens).padStart(7)}`,
    `cache ${coloredHit.padStart(6)}`,
    breaksStr,
    st.cyan(formatUsd(a.estimatedCostUsd).padStart(7)),
  ].join("  |  ");
}

export function renderUsageSection(usage: UsageReport, st: Style): string[] {
  const lines: string[] = [];
  lines.push(
    st.bold(
      `Usage & Cache Audit (last ${usage.days}d · overall cache ${formatPct(usage.overallCacheHitRate)} · est. ${formatUsd(usage.totalEstimatedCostUsd)})`
    )
  );

  for (const a of usage.agents) {
    lines.push(renderAgentRow(a, st));
    if (a.agent === "codex" && a.latestRateLimit?.primary) {
      const p = a.latestRateLimit.primary;
      const plan = a.latestRateLimit.planType ? `plan=${a.latestRateLimit.planType}, ` : "";
      const resetIso =
        p.resetsAtEpochSeconds > 0
          ? new Date(p.resetsAtEpochSeconds * 1000).toISOString().slice(0, 16) + "Z"
          : "unknown";
      lines.push(
        `    ${st.dim("Codex quota:")} ${renderProgressBar(p.usedPercent)} ${p.usedPercent.toFixed(1)}% used (${plan}window=${p.windowMinutes}m, resets ${resetIso})`
      );
    }
  }

  if (usage.sessions.length > 0) {
    lines.push("");
    lines.push(st.dim("  Top Sessions by Estimated Cost:"));
    const top = [...usage.sessions]
      .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd)
      .slice(0, 5);
    for (const s of top) {
      const proj = s.cwd ? path.basename(s.cwd) || s.cwd : s.sessionId.slice(0, 12);
      const breakNote = s.cacheBreaks > 0 ? st.yellow(` [${s.cacheBreaks} cache breaks]`) : "";
      lines.push(
        `    - [${s.agent}] ${proj.slice(0, 24).padEnd(24)} ${s.model.slice(0, 18).padEnd(18)} ${formatNum(s.totalTokens).padStart(7)} tok  hit ${formatPct(s.cacheHitRate).padStart(5)}  ${formatUsd(s.estimatedCostUsd)}${breakNote}`
      );
    }
  }

  return lines;
}

/**
 * Formats a DoctorReport into crisp human-readable terminal text.
 */
export function formatTerminalReport(
  report: DoctorReport,
  useColor = true
): string {
  const st = makeStyle(useColor);
  const lines: string[] = [];

  const scoreColor =
    report.healthScore >= 85
      ? st.green
      : report.healthScore >= 60
        ? st.yellow
        : st.red;

  lines.push(
    `${st.bold(`agentdoctor v${report.version}`)}  ${st.dim("—")}  Health Score: ${scoreColor(st.bold(`${report.healthScore}/100 (${report.grade})`))}`
  );
  lines.push("");

  if (report.security) {
    lines.push(...renderSecuritySection(report.security, st));
    lines.push("");
  }

  if (report.usage) {
    lines.push(...renderUsageSection(report.usage, st));
    lines.push("");
  }

  return lines.join("\n");
}
