# agentdoctor

**面向 Codex CLI、Claude Code、Gemini CLI 与 OpenCode 的零依赖本地体检、安全扫描与 Token/缓存审计 CLI。**  
**100% 本地离线 · 零运行时依赖 · 无需 API Key · 原生支持 SARIF 2.1.0**

[English README](./README.md)

![agentdoctor 终端运行效果图](https://raw.githubusercontent.com/ruirui125/agentdoctor/main/assets/demo-terminal.png)

---

## 为什么做这个工具？

每天同时开 Codex CLI 和 Claude Code 干活时，最容易踩中两个隐蔽的坑：

1. **配置泄密与免确认高危策略**：`.claude/settings.local.json`、`.codex/auth.json` 或带明文密钥的 `.mcp.json` 忘加进 `.gitignore`，或者残留 `Bash(*)`、`approval_policy = "never"`、未锁版本的 `npx -y` MCP 服务、以及个人电脑 `/Users/xxx/` 绝对路径直接提交进了团队仓库。
2. **莫名撞限额墙、缓存悄悄失效**：不知道哪个项目烧掉了周额度，也不知道对话中途 `shapeHash` 变化或规则文件过大把 Prompt Cache 打穿了。

`agentdoctor` 全程离线 1 秒扫描这两类问题，直接给出修复建议、量化缓存命中率和 Codex 实时配额窗口。

## 快速上手（免全局安装）

```bash
# 完整体检（当前目录安全扫描 + 近 30 天本地 Token 与缓存审计）
npx agentdoctor

# 直接从 GitHub 运行（无需等 npm 缓存）
npx github:ruirui125/agentdoctor

# 连同本机全局配置 (~/.codex, ~/.claude, ~/.gemini) 一起扫描
npx agentdoctor security --global

# 只看近 30 天 Codex CLI + Claude Code 的消耗、缓存断点与实时配额
npx agentdoctor usage --days 30

# 自动往 .gitignore 补齐推荐忽略规则
npx agentdoctor init-ignore --write
```

## 隐私与准确性保证

- **零联网、零遥测**：所有扫描和日志解析 100% 在本机内存完成。
- **零原样密钥输出**：所有命中的凭证都会先经过 `redactSecret()` 脱敏再输出到终端、`--json` 或 `--sarif`。
- **不重复算账**：流式逐行读取 JSONL，按 `message.id` / `response_id` 精确去重，忽略 `<synthetic>` 占位模型，并将 OpenAI 已包含在 `input_tokens` 中的 `cached_input_tokens` 拆开计费。

## 开源协议

[MIT](./LICENSE)
