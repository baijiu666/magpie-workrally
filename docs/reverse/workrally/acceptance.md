# magpie-workrally 验收表（19 行）

逆向依据：`D:\AI\magpie\workrally-reverse\`（endpoints.json、structure.md、chat-protocol.md、models.md、login.md、quota-tasks.md）。
桌面端来源：`C:\Users\baijiuya\Downloads\workrally-0.9.27-win-x64-setup.exe`，313225544 字节，NSIS 3 Unicode（electron-builder）。

| # | 项 | 现状 | 来源 | 证据 |
|---|---|---|---|---|
| 1 | 逆向 | 通过。201 条接口来自 asar 全量提取；聊天、目录、登录、额度、任务五块均有结论；未决 4 项列在文件末 | 桌面端 asar | endpoints.json；chat-protocol.md；models.md；login.md；quota-tasks.md |
| 2 | 逆向来源与产物 | 通过。只用桌面端安装包，未用前端 JS；产物入库并逐条带 `file:line:col` | 2.1 | 同上 6 个文件 |
| 3 | 清单与官网 | 通过。id `workrally`（无内置冲突）、name `WorkRally`、website `https://workrally.qq.com/`（`curl -iL` 200，title「WorkRally-腾讯专业影视AI创作平台」） | 4.3 | icon.json；agent 实测 2026-12-11 |
| 4 | 图标 | 通过。`extract\app64\resources\icons\favicon.png`，1024×1024 RGBA，330368 B，sha256 89d95b40…；data URI 440514 字符 | 5 | icon.json |
| 5 | 登录 | 通过。浏览器登录（`ps-login?source=client`，拦截 `tviLoginCallback` 的 set-cookie）+ 从本机导入（Windows DPAPI/AES-256-GCM、macOS Keychain/AES-128-CBC、Linux secret-tool/AES-128-CBC） | 6 | login.md |
| 6 | 并发 | 不适用。真实调用全档返回 HTTP 402 `insufficient_quota`（账号积分耗尽），拿不到任何成功样本；客户端也无并发常量 | 7 | live\concurrency.tsv；live\errors\402-insufficient-quota.json |
| 7 | 首行 | 不设置。三条来源全部用户可改：`app system.md`、企业提示词、英文兜底；中文那句是 `PERSONA.md` 默认值，走 `<profile name="PERSONA">` 槽位 | 9.2 | chat-protocol.md §7；main.js:3215:10；RW:5496:134927 |
| 8 | 模型 | 通过。目录 64 条 = 8 聊天 + 24 图像 + 30 视频 + 2 TTS；8/8 聊天连通、8/8 工具、8/8 推理；视觉 6/8（`hy4` 声明 false 实测 true，`minimax-m3-external` 三色只对 1 色判 false）；输出上限逐个实测，`doubao` 实测 33115 低于声明 128000；音频只列能力 12/106 的文字转语音（2 条，走 `/v1/audio/speech`），能力 14/15 的 6 条不列出（音色克隆与音乐生成没有宿主可表示的输出类型）；每条名称按 `web_show_name` → `name` → `en_name` → 描述首句取第一个可用值；候选等于 id 时仅当 id 不可读（小写字母数字裸串 ≥6 位或纯数字）才跳过，`MiniMax-M4` 正常显示名称且不打 tag；不可读 id 且无候选时才保留 id 并加 `tag:"未命名"` | 4.4 | live\desktop-models.raw.json；live\capabilities.tsv；live\output-limits-final.tsv；task-models.md §3 |
| 9 | 额度 | 通过（实测复核）。`Billing/GetCorpTotalQuota` → `total_quota=-1`（不限）、`used_amount=0`、`remaining_quota=-1`；`Billing/GetCorpQuotaMode` → `mode=1`、`reset_cycle=3`（月）、`quota_enabled=false`；`Billing/GetBalance` → `balance=0`、`present_balance=0`；真实拦截为 HTTP 402 `{"type":"insufficient_quota","code":"2011"}` | 8 | quota-tasks.md A5；live\quota-probes\_summary.tsv |
| 10 | 订阅 | 不适用。客户端无 plan、无到期、无自动续费；清单只存「积分 + 额度周期」说明 | 9.1 | quota-tasks.md A6（全 asar 0 命中） |
| 11 | 原生对齐 | 通过。13 维写入 `docs/parity.md`：已对齐 6、宿主限制 5、不适用 2、未对齐 0（模型目录 64 条、音频口径、视频 id 显示限制均已复核） | 14 | docs\parity.md；live\* |
| 12 | 性能 | 通过。桩 fetch + `process.hrtime` 计时，n=200、预热 20：p50 `listModels` 0.94 ms、`chat` 本地 0.03 ms、`usage` 0.08 ms；首轮基线 0.904 / 0.022 / 0.152 ms | 11.1 | docs\parity.md 性能基线 |
| 13 | 代码 | 通过。渠道名/官网/图标只在 `package.json` 的 `magpie.providers`；无死代码；`node scripts/check.mjs .` 通过 133 · 失败 0（含 1 项提交前跳过的未跟踪文件检查） | 11 | scripts\check.mjs |
| 14 | 测试 | 通过。`node --test "tests/*.test.mjs"` 78 项通过、0 失败；沙箱冒烟受账号 402 限制，标「未验证：额度」 | 10 | tests\*.test.mjs |
| 15 | 属性测试 | 通过。5 条不变量（错误映射全函数且幂等、SSE 逐字节恒等、size 互逆、退避封顶、模型总数守恒且主输出唯一），每条 600 例 | 10.4 | tests\properties.test.mjs |
| 16 | 交付 | 未完成推送。代码与测试已就绪；当前仓库 0 个提交，`git status --short` 全部为未跟踪（`??`），未用 GitHub API 推送 | 17 | git status |
| 17 | 多账号与回退 | 部分。桌面端单账号（`uid:corpId`），多企业用 `switch-login {corp_id}`；导入枚举全部 cookie 集；账号显示名 `userInfo.corp.self.name`，实测 `baijiu`；客户端运行中 Cookie 库被独占，本机导入需关闭客户端（login.md §12）；宿主字段语义见 login.md 新增节 | 6.6/6.7 | login.md §11；live\account.json |
| 18 | 分工 | 通过。逆向与实测均由子智能体执行，主对话只填表与验收 | 13 | 本表 |
| 19 | 导出账号 | 已实现。`auth.action` 导出该账号 cookie 到 `~/Downloads/magpie-workrally-accounts-<时间戳>.json`，POSIX 0600；本机未做真实账号导出验证 | 6.8 | src\export-accounts.mjs |

## 未决（来自四份逆向）

1. Cookie 最小集：客户端全量透传，未做剔除实验。
2. `inputPricePerM` 单位与 `66.66` 的换算语义（推断为倍率基准）。
3. `agent/stream` 的 `type` 权威枚举。
4. COS 上传与 `GetTmpToken` 的字段有效期（图片先传 COS 再发 `asset://`）。
