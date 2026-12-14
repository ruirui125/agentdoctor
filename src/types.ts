/**
 * Core domain types for agentdoctor security scanning, usage auditing, and reporting.
 */

export type Severity = "critical" | "high" | "medium" | "low" | "info";

export type AgentKind = "codex" | "claude";

export type RuleId =
  | "SEC-001"
  | "SEC-002"
  | "SEC-003"
  | "SEC-004"
  | "SEC-005"
  | "SEC-006";

export interface Finding {
  ruleId: RuleId;
  severity: Severity;
  title: string;
  message: string;
  file: string;
  line?: number;
  snippet?: string;
  remediation: string;
  scope: "repo" | "global";
}

export interface SecurityReport {
  scannedFiles: number;
  targetPath: string;
  includeGlobal: boolean;
  findings: Finding[];
  countsBySeverity: Record<Severity, number>;
}

export interface RateLimitWindow {
  usedPercent: number;
  windowMinutes: number;
  resetsAtEpochSeconds: number;
}

export interface RateLimitSnapshot {
  limitId: string;
  planType?: string;
  primary?: RateLimitWindow;
  secondary?: RateLimitWindow;
  rateLimitReachedType?: string;
  spendControlReached?: boolean;
  observedAt?: string;
}

export interface SessionUsage {
  agent: AgentKind;
  sessionId: string;
  filePath: string;
  cwd?: string;
  model: string;
  startedAt?: string;
  lastActivityAt?: string;
  turns: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  /** Ratio in [0, 1] of prompt tokens served from cache. */
  cacheHitRate: number;
  /** Number of mid-session prompt shape mutations or sudden cache-write spikes after warmup. */
  cacheBreaks: number;
  estimatedCostUsd: number;
  approvalPolicy?: string;
}

export interface AgentUsageSummary {
  agent: AgentKind;
  directory: string;
  exists: boolean;
  filesScanned: number;
  parseErrors: number;
  sessionsCount: number;
  turns: number;
  inputTokens: number;
  cachedInputTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  cacheHitRate: number;
  cacheBreaks: number;
  estimatedCostUsd: number;
  latestRateLimit?: RateLimitSnapshot;
}

export interface UsageReport {
  days: number;
  sinceIso: string;
  agents: AgentUsageSummary[];
  sessions: SessionUsage[];
  totalEstimatedCostUsd: number;
  totalTokens: number;
  overallCacheHitRate: number;
  totalCacheBreaks: number;
}

export interface DoctorReport {
  version: string;
  generatedAt: string;
  healthScore: number;
  grade: "A" | "B" | "C" | "D" | "F";
  security?: SecurityReport;
  usage?: UsageReport;
}

export const SEVERITY_ORDER: Record<Severity, number> = {
  critical: 4,
  high: 3,
  medium: 2,
  low: 1,
  info: 0,
};
