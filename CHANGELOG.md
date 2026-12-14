# Changelog

All notable changes to `agentdoctor` will be documented in this file.

## [0.1.0] - 2026-12-14

### Added
- Initial public release with zero runtime dependencies.
- `security` scanner (`SEC-001` through `SEC-006`) with automatic secret redaction, `--global` config checks, `.gitignore` hygiene, MCP validation, and SARIF 2.1.0 output.
- Streaming `usage` auditor for Codex CLI (`~/.codex/sessions/**/*.jsonl`) and Claude Code (`~/.claude/projects/**/*.jsonl`) with `message.id` deduplication, OpenAI cached-input normalization, `shapeHash` cache-break detection, and live rate-limit reporting.
- `init-ignore` helper and composite GitHub Action (`action.yml`).
