# agentdoctor

[![CI](https://github.com/ruirui125/agentdoctor/actions/workflows/ci.yml/badge.svg)](https://github.com/ruirui125/agentdoctor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#why-agentdoctor)

**`brew doctor` + security & prompt-cache auditor for Codex CLI, Claude Code, Gemini CLI, and OpenCode.**  
Runs **100% locally with zero runtime dependencies and zero API keys**.

[中文文档](./README_CN.md)

---

## Why agentdoctor?

Coding agents move fast—and leave two blind spots behind:

1. **Silent security leaks & overly broad permissions** — API keys in MCP configs, untracked `.claude/settings.local.json` / `.codex/auth.json` inside Git repos, `Bash(*)` / `approval_policy = "never"`, or hardcoded `/Users/<name>/` paths committed to shared repos.
2. **Mystery token burn & broken prompt caching** — hitting 5-hour or weekly quota walls without knowing which session broke prefix caching (`shapeHash` drift or cache-write spikes) or drove up API-equivalent spend.

`agentdoctor` audits both in seconds with deterministic checks and SARIF 2.1.0 output for CI.

## Quick Start

```bash
# Run full security hygiene + local token/cache audit in current directory
npx agentdoctor

# Security audit including global configs (~/.codex, ~/.claude, ~/.gemini)
npx agentdoctor security --global

# Token, prompt-cache hit rate & Codex rate-limit snapshot (last 30 days)
npx agentdoctor usage --days 30

# Preview or append safe agent patterns to .gitignore
npx agentdoctor init-ignore --write
```

## Example Output

```text
agentdoctor v0.1.0  —  Health Score: 92/100 (A)

Security & Hygiene (4 files scanned)
  PASS  No security or hygiene issues detected.

Usage & Cache Audit (last 30d · overall cache 84.2% · est. $18.40)
  Codex CLI    |  11 sess |  142 turns | total   4.21M | cache  81.6% | 0 breaks |   $6.15
    Codex quota: [##--------------] 12.0% used (plan=prolite, window=10080m)
  Claude Code  |  19 sess |  318 turns | total  12.60M | cache  85.1% | 1 breaks |  $12.25
```

## Security Rules (`SEC-001` – `SEC-006`)

| Rule | Severity | What It Checks |
| :--- | :--- | :--- |
| `SEC-001` | `critical` | Hardcoded secrets (`sk-proj-*`, `sk-ant-*`, `ghp_*`, `github_pat_*`, `AIza*`, `AKIA*`, `Bearer *`) with placeholder filtering & redacted snippets |
| `SEC-002` | `high` | Sensitive agent files (`.claude/settings.local.json`, `.codex/auth.json`, `.mcp.json`) inside a Git repo missing from `.gitignore` |
| `SEC-003` | `high` | Dangerous permission bypasses (`Bash(*)`, `dangerouslySkipPermissions: true`, `approval_policy = "never"`, `sandbox_mode = "danger-full-access"`) |
| `SEC-004` | `medium` | Hardcoded personal filesystem paths (`/Users/...`, `/home/...`, `C:\Users\...`) in shared repo instruction or MCP files |
| `SEC-005` | `medium` | Risky or broken MCP configs: unpinned `npx -y <pkg>` without `@version`, missing local script targets, or literal `env` credentials |
| `SEC-006` | `low` | Bloated root instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md` > 20 KB) inflating every turn |

## GitHub Action (SARIF Code Scanning)

```yaml
- uses: ruirui125/agentdoctor@v0.1.0
  with:
    path: "."
    fail-on: "high"
    sarif-file: "agentdoctor.sarif"
```

## Privacy & Redaction Guarantee

- **100% offline**: `agentdoctor` never makes network requests and never uploads logs or configs.
- **No raw secrets in output**: every `SEC-001` and `SEC-005` match passes through `redactSecret()` before appearing in terminal text, `--json`, or `--sarif`.
- **No double-counted tokens**: streams JSONL line by line, deduplicates Claude streaming chunks by `message.id`, and accounts for OpenAI `cached_input_tokens` inside `input_tokens`.

## License

[MIT](./LICENSE)
