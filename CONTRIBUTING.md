# Contributing to agentdoctor

Thanks for your interest in contributing to `agentdoctor`!

## Development Setup

```bash
npm ci
npm run typecheck
npm test
npm run build
```

## Guidelines

- **Zero runtime dependencies**: keep `dependencies` empty in `package.json` so `npx agentdoctor` stays fast and auditable.
- **No network calls**: all scanning and log parsing must stay 100% local and deterministic.
- **Synthetic test fixtures only**: never commit real API keys, tokens, or personal session logs in tests—use synthetic fixtures and assert redaction on every new secret rule.
- **Keep parsers tolerant**: coding-agent log schemas evolve across CLI versions; handle missing fields and malformed JSONL lines gracefully.
