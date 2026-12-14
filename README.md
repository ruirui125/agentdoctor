# agentdoctor

[![CI](https://github.com/ruirui125/agentdoctor/actions/workflows/ci.yml/badge.svg)](https://github.com/ruirui125/agentdoctor/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](./LICENSE)
[![Zero Dependencies](https://img.shields.io/badge/dependencies-0-brightgreen.svg)](#privacy--accuracy-guarantees)

**The `brew doctor` for AI coding agents — catch leaked credentials, unsafe permissions, broken MCPs, and prompt-cache misses across Codex CLI, Claude Code, Gemini CLI, and OpenCode.**

**100% local · Zero runtime dependencies · No API key required · SARIF 2.1.0 ready**

[中文文档](./README_CN.md)

![agentdoctor terminal demo](https://raw.githubusercontent.com/ruirui125/agentdoctor/main/assets/demo-terminal.png)

---

## Why I Built This

If you run Codex CLI and Claude Code every day, two problems show up fast:

1. **Silent config & credential leaks** — `.claude/settings.local.json`, `.codex/auth.json`, or `.mcp.json` with literal API keys, `Bash(*)` / `approval_policy = "never"` wildcards, unpinned `npx -y` MCP servers, or `/Users/yourname/` paths slipping into Git.
2. **Mystery token burn & rate-limit walls** — hitting your 5-hour or weekly cap without knowing which session broke prompt prefix caching (`shapeHash` drift or post-warmup cache writes) or inflated per-turn context.

`agentdoctor` runs deterministic checks across your repo config and local agent session transcripts in under a second—completely offline.

## Quick Start (Zero Install)

```bash
# Run both security scan + 30-day usage & cache audit in the current repo
npx agentdoctor

# Or run directly from GitHub without waiting for npm cache
npx github:ruirui125/agentdoctor

# Security audit including global agent configs (~/.codex, ~/.claude, ~/.gemini)
npx agentdoctor security --global

# Audit local Codex CLI + Claude Code token burn, cache hit rate & live Codex quota window
npx agentdoctor usage --days 30

# Preview or append safe coding-agent patterns to .gitignore
npx agentdoctor init-ignore --write
```

## Security & Hygiene Rules (`SEC-001` – `SEC-006`)

| Rule | Severity | What It Catches |
| :--- | :--- | :--- |
| `SEC-001` | `critical` | Hardcoded keys/tokens (`sk-proj-*`, `sk-ant-*`, `ghp_*`, `github_pat_*`, `AIza*`, `AKIA*`, `Bearer *`) with placeholder filtering & mandatory redaction |
| `SEC-002` | `high` | Sensitive local agent files (`.claude/settings.local.json`, `.codex/auth.json`, `.mcp.json`) in a Git repo missing from `.gitignore` |
| `SEC-003` | `high` | Permissive execution overrides (`Bash(*)`, `dangerouslySkipPermissions: true`, `approval_policy = "never"`, `sandbox_mode = "danger-full-access"`) |
| `SEC-004` | `medium` | Machine-specific absolute paths (`/Users/...`, `/home/...`, `C:\Users\...`) in shared repo `AGENTS.md`, `CLAUDE.md`, or `.mcp.json` |
| `SEC-005` | `medium` | Unpinned `npx -y <pkg>` MCP commands, broken local script paths in `args`, or literal `env` credentials |
| `SEC-006` | `low` | Oversized root instruction files (`AGENTS.md`, `CLAUDE.md`, `GEMINI.md` > 20 KB) inflating every prompt turn |

## GitHub Action (SARIF Code Scanning)

Drop `agentdoctor` into any repository workflow to fail PRs before agent credentials or unsafe `Bash(*)` policies land on `main`:

```yaml
- uses: ruirui125/agentdoctor@v0.1.0
  with:
    path: "."
    fail-on: "high"
    sarif-file: "agentdoctor.sarif"
```

## Privacy & Accuracy Guarantees

- **Zero network & zero telemetry**: `agentdoctor` never reads external URLs or uploads logs/configs.
- **Automatic credential redaction**: Every `SEC-001` and `SEC-005` snippet passes through `redactSecret()` before printing to stdout, `--json`, or `--sarif`.
- **No double-counted tokens**: Streams JSONL line by line (`readline`), deduplicates Claude streaming chunks by `message.id` and Codex records by `response_id`, excludes synthetic error markers, and avoids billing `cached_input_tokens` twice inside OpenAI `input_tokens`.

## Contributing

Contributions for additional coding agents (`OpenCode`, `Cursor`, `Windsurf`, `Goose`) and new deterministic security rules are welcome. See [CONTRIBUTING.md](./CONTRIBUTING.md).

## License

[MIT](./LICENSE)
