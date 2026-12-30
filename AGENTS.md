# AGENTS.md — team-mailbox

team-mailbox 是只在使用者本机运行的团队邮箱账号管理工具；技术栈为 Bun + `bun:sqlite` + 原生前端单页应用，桌面壳使用 Python/pywebview（Edge WebView2）。

## 强制门禁

- 提交前必须运行 `bun run verify`；它依次执行 `bun test`、`bun run typecheck`、`bun run lint` 和 `bun scripts/guard.mjs`。
- CI 的 `verify`、`gate-integrity`、`desktop-smoke` 必须全部绿色才能合并。
- 全绿才能提交/合并；不得跳过、禁用或静默任何检查。

## 门禁覆盖

- 行为测试、TypeScript 类型检查和 ESLint。
- 行数上限登记与棘轮：新增跟踪文本文件必须登记到 `scripts/guard-limits.json`。
- 禁跳过、禁静默和禁绕过测试的标记。
- 前端禁止外链脚本、样式、字体、图片和直接外网请求。
- 服务与桌面壳只绑定 `127.0.0.1:8788`。
- 禁止真实数据、日志、密钥、环境文件、个人标识和本机绝对路径入库。

## 架构合同

`docs/architecture.md` 是仓库架构合同。开始改动前先读它；模块职责、数据流、硬边界和门禁清单以该文件为准。

## 门禁文件改动授权

修改门禁骨架、行数上限、CI 或桌面冒烟相关文件时，必须在提交信息或 PR 正文写明 `Guardrail-Change: <理由>`；`fix` PR 还必须按 gate-integrity 规则带关联回归测试。

## 默认开发方式（pstack / 土豆姐）

所有项目默认按 pstack 走，不用等用户重申：先读本文件与架构合同，门禁不全绿不提交；流程：架构合同 → 可验证小切片 → 硬门禁与回归测试 → 独立干净会话验收；修 bug 先复现再修根因。
