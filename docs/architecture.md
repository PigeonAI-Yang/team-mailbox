# team-mailbox 架构合同

## 目标

team-mailbox 是只在使用者本机运行的团队邮箱账号管理小工具。它集中保存账号、密码、TOTP 密钥和接码 API 链接，并提供本机页面查询、复制、导入、导出和验证码历史。

## 模块职责

- `src/index.ts`：进程入口，启动 Bun HTTP 服务。
- `src/app.ts`：HTTP 路由、请求校验、静态文件服务和安全响应头；`startServer` 默认只绑定 `127.0.0.1:8788`。
- `src/db.ts`：SQLite schema、账号 CRUD、导入导出和统计；`src/db_history.ts`：验证码历史读写（由 `db.ts` re-export，保持现有 import 路径）。
- `src/importer.ts`：账号导入文本解析、字段校验和邮箱类型推断。
- `src/proxy.ts`：由本机后端代理请求账号自己的接码 API，并把结果写入历史。
- `src/totp.ts`：RFC 6238 TOTP 计算。
- `public/`：无框架单页应用；`app.js` 是浏览器 ES module 入口，`js/` 为交互模块，`styles/` 按原层叠顺序存放样式；只调用同源 `/api/*`，不引用外部 CDN、统计或远程脚本。
- `desktop_app.py`：pywebview/Edge WebView2 桌面壳入口；`desktop_win.py` 封装单实例/Job Object/原生提示，`desktop_backend.py` 负责后端探测与 Bun 子进程，`desktop_window.py` 负责窗口与关闭守护。
- `scripts/`：图标、快捷方式和仓库护栏脚本。
- `tests/`：使用假账号、假密钥和本机 mock 接码服务的行为测试。

## 数据流

```text
public/ SPA 或 pywebview 桌面窗口
  → http://127.0.0.1:8788 本机 Bun 服务
  → src/app.ts 路由与校验
  → src/db.ts
  → 本机 SQLite data/team-mailbox.sqlite
```

查验证码时，浏览器仍只请求本机后端；`src/proxy.ts` 再按该账号自己保存的接码 API 链接发起 GET，并把标准化结果和错误写入本机历史。

## 硬边界

1. 服务只监听 `127.0.0.1`，不得绑定 `0.0.0.0`、局域网或公网地址。
2. SQLite、导出内容、日志和凭据只留本机；`data/`、`logs/`、`.env`、密钥文件不得入库。
3. 前端不得加载外链脚本、样式、字体、图片或通过前端直接请求外网 API。
4. 仓库、测试、文档、截图和提交记录不得包含真实凭据、真实邮箱、个人标识或本机绝对路径。
5. 测试数据只使用假邮箱、假密码、假 TOTP secret 和本机 mock server。
6. 桌面壳可以复用已有本机后端，但不得把后端暴露给其他设备。

## 门禁清单

- 本地：`bun run verify` = `bun test` + `bun run typecheck`（TypeScript 7 `tsc --noEmit`）+ `bun run lint`（ESLint flat config）+ `bun scripts/guard.mjs`。
- lint：`eslint.config.mjs` 覆盖 `src/**/*.ts`、`tests/**/*.ts`、`public/**/*.js` 浏览器 ES module 和 `scripts/**/*.mjs`；`typescript-eslint` 使用 TypeScript 6 API 包，类型检查仍由 TypeScript 7 sidecar 执行。
- 护栏：`bun run guard` 单独执行 `scripts/guard.mjs`；`bun run gate-integrity` 在 PR/push 上下文中检查行数棘轮、门禁变更声明和 fix 回归测试。
- CI：GitHub Actions 的 `verify`、`gate-integrity`、`desktop-smoke` job 必须在 push 到 `main` 和 PR 中通过。
- `main` 分支保护：必需 check 为 `verify`、`gate-integrity`、`desktop-smoke`，strict 更新、enforce admins、线性历史、禁止强推、禁止删除、要求解决会话。
- 变更流程：分支 → PR → CI 绿 → squash merge；改门禁文件必须在 PR 正文或提交信息写明 `Guardrail-Change: <理由>`。

## guard 受管文本文件集合

`guard` 对 git 跟踪的 `.js`、`.ts`、`.mjs`、`.css`、`.html`、`.py`、`.ps1`、`.md`、`.json`、`.bat`、`.yml`、`.yaml` 以及 `.gitignore` 做行数登记。新增这些类型的文件必须同时加入 `scripts/guard-limits.json`；未登记会失败，不能用新增文件绕过行数棘轮。
