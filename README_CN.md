# agentdoctor

**面向 Codex CLI、Claude Code、Gemini CLI 与 OpenCode 的零依赖本地体检、安全扫描与 Token/缓存审计 CLI。**  
全程 **100% 本地离线运行、零运行时依赖、无需 API Key**。

[English README](./README.md)

---

## 核心解决什么问题？

1. **AI 工具配置泄密与高危权限体检**：检测 `.claude`、`.codex`、`.mcp.json`、`AGENTS.md` 中的明文密钥、未加入 `.gitignore` 的本地授权文件、`Bash(*)` / `approval_policy = "never"` 等高危免确认策略，以及不规范或路径失效的 MCP 服务。
2. **Token 账单与 Prompt Cache 缓存命中率审计**：流式解析本机 `~/.codex/sessions/` 与 `~/.claude/projects/` 日志（按 `message.id` / `response_id` 精确去重，避免流式分块或累计快照重复计算），统计估算费用、缓存命中率、缓存断崖（`shapeHash` 变更或热身后的大额 cache write 突刺）以及 Codex CLI 实时配额窗口。
3. **CI / GitHub Code Scanning 一键门禁**：内置 `--sarif`（SARIF 2.1.0）与 `--fail-on <critical|high|medium|low>`，配套现成 `action.yml`。

## 快速上手

```bash
# 对当前仓库与本机日志做一次完整体检
npx agentdoctor

# 安全扫描（带全局 ~/.codex / ~/.claude / ~/.gemini 检查）
npx agentdoctor security --global

# 查看最近 30 天 Codex CLI + Claude Code 的 Token 与缓存命中率
npx agentdoctor usage --days 30

# 自动把推荐的 AI 工具本地文件规则追加到 .gitignore
npx agentdoctor init-ignore --write
```

## 隐私与脱敏承诺

- **完全离线**：绝不发起任何网络请求，不上传任何代码、日志或配置。
- **零原样密钥输出**：所有命中的凭证都会经过脱敏函数处理，不会在终端、`--json` 或 `--sarif` 中打印完整密钥。

## 开源协议

[MIT](./LICENSE)
