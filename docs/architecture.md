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
- lint：`eslint.config.mjs` 覆盖 `src/**/*.ts`、`tests/**/*.ts`、`public/**/*.js` 浏览器 ES module、`scripts/**/*.mjs` 和 `scripts/**/*.mts`；`typescript-eslint` 使用 TypeScript 6 API 包，类型检查仍由 TypeScript 7 sidecar 执行。
- 护栏：`bun run guard` 单独执行 `scripts/guard.mjs`；`bun run gate-integrity` 在 PR/push 上下文中检查行数棘轮（已有 key 上调必须声明 `Guardrail-Change:`）、门禁骨架变更声明和 fix 回归测试。
- CI：GitHub Actions 的 `verify`、`gate-integrity`、`desktop-smoke` job 必须在 push 到 `main` 和 PR 中通过。
- `main` 分支保护：必需 check 为 `verify`、`gate-integrity`、`desktop-smoke`，strict 更新、enforce admins、线性历史、禁止强推、禁止删除、要求解决会话。
- 变更流程：分支 → PR → CI 绿 → squash merge；改门禁文件必须在 PR 正文或提交信息写明 `Guardrail-Change: <理由>`。
- `gate-integrity` 规则 A：仍存在文件的 limits 条目不得删除；既有 key 上调必须有 `Guardrail-Change:` 声明，新增 key 不得超过 300 行。
- `gate-integrity` 规则 B：`scripts/guard*`、`scripts/gate-integrity*`、桌面冒烟/安装/图标脚本、`start.bat`、`bun.lock`、`.gitignore`、构建配置和 `.github/workflows/**` 变更都必须声明。
- `gate-integrity` 规则 C：大小写不敏感的 `^fix` 标题会触发回归测试要求；tests diff 必须新增带 `expect`/`assert` 断言的 `test`/`it` 声明，且新增测试文件必须 import/require 至少一个本 PR 改动的源码文件（源码集合为 `src/**`、`public/js/**`、`scripts/**`，排除 `*.md` 与 `scripts/guard-limits.json`；相对导入允许省略扩展名并做 `.js`→`.ts` 映射）。fix PR 若未改动任何源码文件则直接失败——纯文档/配置修正应改用 `docs:`/`chore:` 标题。

## guard 受管文本文件集合

`guard` 默认把 git 跟踪的文本文件都纳入行数登记，不再按扩展名白名单放行；新增 `.tsx`、`.mts`、`.cts`、`.jsx`、`.cjs`、`.txt` 或其他文本文件都必须同时加入 `scripts/guard-limits.json`，未登记会失败。明确豁免仅限于二进制/生成物扩展（如 `.ico`、图片、字体、压缩包）和生成的 `bun.lock`；`bun.lock` 仍受其他 guard 规则扫描，但不参加行数棘轮。门禁骨架包括 `scripts/guard.mjs`、`scripts/guard-limits.json`、`scripts/gate-integrity.mjs`、`scripts/gate-integrity.d.mts`、`tests/gate_integrity.test.ts`、桌面冒烟脚本、快捷方式/图标脚本、`start.bat`、`bun.lock`、`.gitignore`、ESLint/TypeScript/package 配置和 `.github/workflows/**`；修改这些文件必须声明 `Guardrail-Change:`。
