import type { Finding, SecurityReport, Severity } from "../types.js";

function toSarifLevel(severity: Severity): "error" | "warning" | "note" {
  switch (severity) {
    case "critical":
    case "high":
      return "error";
    case "medium":
      return "warning";
    case "low":
    case "info":
      return "note";
  }
}

const RULE_DESCRIPTIONS: Record<string, { name: string; shortDescription: string }> = {
  "SEC-001": {
    name: "HardcodedSecret",
    shortDescription: "Hardcoded API key or token inside coding-agent config",
  },
  "SEC-002": {
    name: "SensitiveAgentFileUnignored",
    shortDescription: "Sensitive local agent file missing from .gitignore",
  },
  "SEC-003": {
    name: "DangerousAgentPermission",
    shortDescription: "Overly permissive execution or approval bypass policy",
  },
  "SEC-004": {
    name: "HardcodedPersonalPath",
    shortDescription: "Personal machine absolute path in shared repo instructions",
  },
  "SEC-005": {
    name: "RiskyOrBrokenMcpConfig",
    shortDescription: "Unpinned npx MCP package, missing script path, or literal env secret",
  },
  "SEC-006": {
    name: "BloatedInstructionFile",
    shortDescription: "Large root agent instruction file inflating per-turn token usage",
  },
};

/**
 * Formats a SecurityReport as SARIF 2.1.0 JSON for GitHub Code Scanning.
 */
export function formatSarif(report: SecurityReport, version: string): string {
  const usedRuleIds = Array.from(new Set(report.findings.map((f) => f.ruleId)));
  const rules = usedRuleIds.map((id) => {
    const meta = RULE_DESCRIPTIONS[id] ?? {
      name: id,
      shortDescription: "agentdoctor security rule",
    };
    return {
      id,
      name: meta.name,
      shortDescription: { text: meta.shortDescription },
    };
  });

  const results = report.findings.map((f: Finding) => {
    const region = f.line !== undefined ? { startLine: f.line } : undefined;
    const physicalLocation: Record<string, unknown> = {
      artifactLocation: {
        uri: f.file.replaceAll("\\", "/"),
      },
    };
    if (region) {
      physicalLocation.region = region;
    }

    return {
      ruleId: f.ruleId,
      level: toSarifLevel(f.severity),
      message: {
        text: f.snippet
          ? `${f.message} Snippet: ${f.snippet} Remediation: ${f.remediation}`
          : `${f.message} Remediation: ${f.remediation}`,
      },
      locations: [{ physicalLocation }],
    };
  });

  const sarif = {
    $schema:
      "https://raw.githubusercontent.com/oasis-tcs/sarif-spec/master/Schemata/sarif-schema-2.1.0.json",
    version: "2.1.0",
    runs: [
      {
        tool: {
          driver: {
            name: "agentdoctor",
            version,
            informationUri: "https://github.com/ruirui125/agentdoctor",
            rules,
          },
        },
        results,
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}
