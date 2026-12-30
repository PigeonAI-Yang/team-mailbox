# 团队邮箱管家

一个只运行在本机的团队邮箱账号管理小工具，用于集中管理老板团队里的多个 GPT 账号邮箱（例如 iCloud、Outlook 等）。它提供账号导入、搜索筛选、密码复制、TOTP 动态码、接码验证码查询、本机历史记录和导出功能。

## 技术栈与边界

- Bun + `bun:sqlite` + 原生前端单页应用
- 只监听 `127.0.0.1:8788`，不绑定局域网或公网地址
- 数据保存在本机 `data/team-mailbox.sqlite`
- 页面不引用外部 CDN、第三方统计或远程脚本
- 除账号自己配置的接码 API 链接外，不会向其他外部地址发送账号凭据
- 仓库公开，但真实数据、日志、凭据、个人标识和本机绝对路径不得入库

## 桌面应用

推荐日常使用桌面快捷方式：双击桌面上的 **团队邮箱管家** 图标，会打开独立的原生窗口（Edge WebView2，无浏览器地址栏、无控制台黑框），窗口内就是本工具的页面。

- 停止应用：直接关闭窗口。由桌面应用启动的 Bun 后端会一起退出，`127.0.0.1:8788` 端口随之释放。
- 单实例：已经打开时再双击图标，只会唤起已有窗口，不会重复开后端。
- 如果 `8788` 已经被本工具的其它后端占用，桌面窗口会复用它；这种情况下关窗不会停止那个外部后端。
- 日志位置：`logs/desktop.log`（桌面外壳）和 `logs/backend.log`（Bun 后端输出）。日志目录已 gitignore。
- 重新安装桌面快捷方式：在仓库根目录运行 `powershell -NoProfile -ExecutionPolicy Bypass -File scripts\install-shortcut.ps1`。
- 桌面图标文件为 `app.ico`，可用 `python scripts\make_icon.py` 重新生成。

`start.bat` 仍然保留可用；它会按旧方式启动服务并打开系统默认浏览器。

## 启动

要求：Windows 本机已安装 Bun。

```bat
cd team-mailbox
bun install
bun run start
```

启动后打开：

```text
http://127.0.0.1:8788
```

也可以双击 `start.bat`：它会检测 Bun、启动服务并打开浏览器。停止服务时在该窗口按 `Ctrl+C` 或关闭窗口。

## 验证

```bat
cd team-mailbox
bun install
bun run verify
```

当前 `verify` 先执行 `bun test`，再执行 `bun run typecheck`（TypeScript 7 `tsc --noEmit`）、`bun run lint`（ESLint），最后执行 `bun scripts/guard.mjs`。

测试只使用假邮箱、假密码、假 TOTP 密钥和本机 mock 接码 API；不要把真实账号或真实凭据写进仓库、测试、截图或提交记录。

## 开发与门禁

- 提交前运行 `bun run verify`；只跑类型检查可用 `bun run typecheck`，只跑 ESLint 可用 `bun run lint`，只跑仓库护栏可用 `bun run guard`。
- CI 的 `verify`、`gate-integrity`、`desktop-smoke` 检查必须在 PR 中通过后才允许合并。
- 变更流程：分支 → PR → CI 绿 → squash merge；`main` 使用线性历史，禁止强推和删除。
- 护栏覆盖行数上限、禁跳过/禁静默、前端外链、本机绑定、脱敏、真实数据不入库和门禁防篡改；所有新跟踪文本文件默认都要登记行数上限，`fix` PR 必须带新增回归测试（声明+断言，且测试文件须导入本 PR 改动的源码文件），上调既有行数上限或修改门禁骨架必须在 PR 正文/提交信息声明 `Guardrail-Change: <理由>`；桌面冒烟可用 `python scripts/desktop_smoke.py` 本地运行。

## 导入格式

推荐每行一个账号：

```text
邮箱----密码----TOTP密钥----接码API链接
```

兼容两段格式：

```text
邮箱----密码
```

也兼容同样字段顺序的 CSV 或 Tab 分隔；含引号、逗号或 Tab 的行优先按对应格式解析。解析规则：

- 忽略空行和每行首尾空白
- 字段顺序固定为：邮箱、密码、TOTP 密钥、接码 API 链接
- 邮箱和密码必填；TOTP 密钥、接码 API 链接可空
- 同一批导入内容里邮箱重复时，保留首次出现行，其余记为跳过
- 邮箱已存在时视为更新：用导入行覆盖密码、TOTP 密钥和接码 API 链接；账号类型、状态、备注保留不变
- 导入结果会显示新增、更新、跳过数量，以及跳过行的原因

示例均为假数据：

```text
demo-fake@icloud.com----fake-pass----JBSWY3DPEHPK3PXP----http://127.0.0.1:8789/code
outlook-fake@outlook.com----fake-outlook-pass
```

## 功能说明

- 账号卡片显示邮箱、类型标签、状态、备注和打码密码
- 密码默认打码，可切换显示，也可一键复制
- 配置 TOTP 密钥的账号显示 6 位动态码和 30 秒倒计时，点击即可复制
- 配置接码 API 链接的账号可点击“查验证码”，由本机后端代理 GET 该账号自己的链接，避免浏览器跨域限制
- 接码返回的 `code`、`login_url`、`type`、`message` 会显示在卡片中，并保存最近 20 条历史
- 每个账号可单独开启 5 秒自动轮询；开关状态保存在当前浏览器 localStorage
- 没有接码 API 链接的账号，“查验证码”按钮置灰
- 支持新增、编辑、删除（有确认）、按文本搜索、按类型和状态筛选
- 导出格式与导入格式一致：普通行仍是 `邮箱----密码----TOTP密钥----接码API链接`；字段含 `----`、换行、引号、逗号或控制字符时使用 `enc:` 百分号转义，导入会自动还原

## 安全注意事项

这个工具保存的是高敏感凭据，请只在使用者自己的可信电脑上运行：

1. 不要把 `data/` 目录、SQLite 文件、导出文本或截图发给他人。
2. 不要把真实账号写入测试文件或提交进 git；仓库内测试全部使用假数据。
3. 不要改动服务绑定地址；保持 `127.0.0.1`。
4. 接码 API 链接本身可能带有访问令牌，粘贴、导出和演示时都应当作密码处理。
5. 删除账号会同时删除该账号的验证码历史。

## 当前 v1 明确不做

- 不做云端同步、多机共享或远程账号托管
- 不做 Outlook IMAP / OAuth 收件；等老板确认凭据形态后再加
- 不向真实外部接码服务发测试请求；测试使用本机 mock server
- 不接入外部 CDN 或第三方统计

## 文件结构

```text
team-mailbox/
├─ public/
│  ├─ index.html       # 单页界面
│  ├─ app.js           # 浏览器 ES module 入口
│  ├─ js/              # 前端交互模块
│  └─ styles/          # 本地样式模块（按原顺序加载）
├─ src/
│  ├─ index.ts         # 启动入口
│  ├─ app.ts           # HTTP 路由与静态资源服务
│  ├─ db.ts            # SQLite schema、账号 CRUD、导入导出、统计
│  ├─ db_history.ts    # 验证码历史读写（由 db.ts re-export）
│  ├─ importer.ts      # 导入文本解析与导出转义
│  ├─ account_validation.ts # 账号字段与格式校验
│  ├─ security.ts      # Host/Origin/Content-Type/框架防护
│  ├─ proxy.ts         # 接码 API 本机代理
│  └─ totp.ts          # RFC 6238 TOTP
├─ desktop_app.py       # 桌面壳入口
├─ desktop_backend.py   # 后端探测与 Bun 子进程
├─ desktop_window.py    # pywebview 窗口与关闭守护
├─ desktop_win.py       # Windows 单实例与 Job Object
├─ desktop_logging.py   # 桌面端日志初始化
├─ desktop_config.py    # 桌面端共享常量
├─ tests/               # 假数据 + 本机 mock 测试
├─ data/                # 本机 SQLite 数据，已 gitignore
├─ start.bat            # Windows 一键启动
└─ package.json
```
