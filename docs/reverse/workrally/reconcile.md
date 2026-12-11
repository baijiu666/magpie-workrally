# WorkRally 逆向结论与代码对账（0.1.5）

逐条列逆向结论、代码落点、是否一致、处理。证据取自 `docs/reverse/workrally/` 与 `workrally-reverse/asar`。行号指本仓库当前文件。

## 1. 聊天协议

| 结论 | 代码落点 | 一致或不一致 | 处理 |
|---|---|---|---|
| 聊天地址 `POST {server}/api/llmproxy/chat/completions`，鉴权靠 Cookie，`Authorization: Bearer rally-proxy` 是占位串（`chat-protocol.md` §1） | `src/chat.mjs:62`（`chat`）、`src/chat.mjs:32`（`chatHeaders`） | 一致 | 不动 |
| 请求头含 `Channel: desktop`、`X-Client-Version: 0.9.27`、`Venus-Session-Id`、`traceparent`（`chat-protocol.md` §1） | `src/http.mjs:86`（`baseHeaders`）、`src/chat.mjs:32` | 一致 | 不动 |
| `Venus-Session-Id` 取 threadId，重试时带 `-failover-<attempt>-<ts36>` 后缀（`chat-protocol.md` §1、§2） | `src/chat.mjs:13`（`threadIdOf`，剥 `-failover-`） | 一致 | 不动 |
| 流式请求带 `stream_options.include_usage:true`（`chat-protocol.md` §1） | `src/chat.mjs`（`withUsageOption`） | 一致 | 不动 |
| 响应是 SSE `data:` 行 + `[DONE]`，不派发 `event:` 名（`chat-protocol.md` §1） | `src/chat.mjs:62`（字节原样透传） | 一致 | 不动 |
| 思考模型且档位非空时请求体带 `reasoning_effort`（`chat-protocol.md` §1、§4） | `src/chat.mjs:25`（`withReasoningEffort`）、`index.mjs:130` 起的 `loader` → `dispatchFetch` 读 `x-magpie-effort` | 不一致（0.1.3 之前没有读宿主档位，请求体永不带该字段） | 已改：宿主 `x-magpie-effort` 头写入 `reasoning_effort`；已有值不覆盖；非法值丢弃 |
| `*-external` 模型客户端强制 `temperature=1`、并强制清空档位（`chat-protocol.md` §1、§4；`models.md` §1.4） | `src/chat.mjs` 不写 `temperature`，`src/models.mjs:103` 不按 `-external` 清空档位 | 不一致 | 保留差异：插件不注入 `temperature`，目录声明的档位照列（见 §2 第 4 行理由） |
| 错误语义：`{code:"401"}`→登录失效；402/额度→`insufficient_quota`；429 限流（`chat-protocol.md` §1） | `src/http.mjs:149`（`failureFromResponse`）、`src/http.mjs:200`（`errorResponse`） | 一致 | 不动 |
| 上游返回的 `model` 与请求不一致时不阻断（宿主规则） | `src/chat.mjs:62` 原样透传 | 一致 | 不动 |

## 2. 模型目录

| 结论 | 代码落点 | 一致或不一致 | 处理 |
|---|---|---|---|
| 聊天目录 `GET /api/wuji/desktopModels`，响应是数组或 `{data:[...]}`，无分页（`models.md` §1.1、§1.2、§1.6） | `src/models.mjs`（`fetchChatModels`） | 一致 | 不动 |
| 目录字段含 `inputPricePerM`、`outputPricePerM`、`cacheReadPricePerM`、`cacheWritePricePerM`（原始响应实测 `tests/fixtures/desktop-models.raw.json`；客户端只读 `inputPricePerM`，`models.md` §1.3） | `src/models.mjs:87`（`freeMarkOf`） | 不一致（0.1.3 把 `inputPricePerM` 当信用倍数写进 `rate`；0.1.4 早段把积分单价写进 `cost`） | 已改：目录单价是渠道积分单价，宿主 `cost` 按美元/百万 token 渲染与统计（`internal/provider/models.go` 的 `Price`、Usage 页按美元汇总），单位不同，故不映射。只保留 `inputPricePerM === 0` 时给 `free: true`，其余不输出任何价格字段；价格只在 README 说明「按积分计费，单价见客户端」 |
| `reasoning_effort` 为 `{options:[...], defaultValue}`，白名单 `minimal/low/medium/high/xhigh/max`，去重（`models.md` §1.4） | `src/models.mjs:93`（`reasoningEffortsOf`） | 不一致（0.1.3 完全没输出档位） | 已改：`variants` 按目录顺序输出；无合法档位或 `supportsReasoning` 为假时 `capabilities.reasoning: false` |
| 客户端对 `-external` 强制 `reasoningEfforts=null`（`models.md` §1.4） | `src/models.mjs:93` 不区分 `-external` | 不一致 | 保留差异：目录对 `glm-5.3-flash-external`、`glm-5.3-external` 明确下发 `options`，插件按目录给档位。理由是插件请求直达上游，不经客户端规范化管线；若上游拒绝该字段，改为按客户端策略清空 |
| 目录未下发 `reasoning_effort` 时客户端按 id 正则补档（`models.md` §1.4，`main.js:67` 的 `zCt`/`rM`） | `src/models.mjs:93` 只读目录 | 不一致 | 不做：本轮目录 8 条里 5 条字段是 `null`（服务端已答"无档位"），不是 `undefined`，原生客户端走 `DKe` 分支同样不补档，行为等价 |
| 聊天模型缺 `contextLength`/`maxOutputTokens` 时不能依赖 `disabled`（宿主 `internal/plugin/providers.go` 的 `Model` 没有 `disabled` 字段） | `src/models.mjs:106`（`chatModelEntry`） | 不一致（0.1.3 设 `disabled: true`，宿主忽略，界面出现 0 上下文的模型） | 已改：`limit` 固定给保守值 `32000/4096` 并加 `tag: "限额未实测"`，全仓不再产出 `disabled` |
| 输出上限按实测（`docs/reverse/workrally/acceptance.md`） | `src/models.mjs` 的 `MEASURED_OUTPUT_TOKENS` | 一致 | 不动 |
| 视觉能力按实测（`acceptance.md` 第 8 行） | `src/models.mjs` 的 `MEASURED_VISION` | 一致 | 不动 |
| 目录总数：8 聊天 + 24 图像 + 30 视频 + 2 TTS = 64（`task-models.md` §3.1–§3.3） | `src/models.mjs:158`（`taskModelEntry`）、`src/models.mjs:242`（`listModels`） | 一致 | 不动 |
| 图像能力 1/2、视频 4/5/6/16/19/101、TTS 12/106；能力 14/15 不列出（宿主无对应输出类型，`task-models.md` §3.3） | `src/models.mjs` 的能力集合常量与 `taskModelEntry` | 一致 | 不动 |

## 3. 额度

| 结论 | 代码落点 | 一致或不一致 | 处理 |
|---|---|---|---|
| 总额/已用/剩余来自 `Billing/GetCorpTotalQuota` 的 `total_quota`/`used_amount`/`remaining_quota`；`reset_cycle` 与 `quota_enabled` 来自 `GetCorpQuotaMode`（`quota-tasks.md` A5，第 80、109–112 行） | `src/quota.mjs`（`usage`、`countedWindowOf`） | 一致 | 不动 |
| `total_quota = -1` 只表示企业未设总额度上限，不等于「不限额」，也不表示有积分。能否调用取决于 `Billing/GetBalance` 的积分余额；本机账号余额 0，真实调用返回 402 `insufficient_quota` | `src/quota.mjs`（`quotaWindowOf` 先判余额） | 不一致（0.1.4 把 `-1` 与 `quota_enabled=false` 判成「不限额」纯文字窗口，藏掉余额 0） | 已改：0.1.5 删除「不限额」，余额优先 |
| 积分余额取 `Billing/GetBalance`：`credit_balances[]` 中 name 含「积分」项的 `balance`，否则 `balance` 或 `present_balance`，任一为有限数即用（skill 8.3；宿主 0.1.6037+） | `src/quota.mjs`（`creditBalanceOf`、`balanceWindowOf`） | 不一致（0.1.4 只在无总量时兜底） | 已改：余额优先于 `total_quota` 与 `quota_enabled`，输出 `{name:"积分", balance, unit:"积分", balanceText}` |
| 无余额、`total_quota > 0` 且 `quota_enabled !== false` 时按总量画条；宿主只认真实总量画条；`display` 只在文字窗口生效；`span` 没有真实锚点会永远显示"30 天后重置"（宿主 `internal/provider/quotas.go`、`assets/app.js:14750`） | `src/quota.mjs`（`countedWindowOf`） | 一致 | 画条窗口只给 `name/limit/amount/used/unit`，不给 `span`/`display` |
| 无余额且无有效总量（`total_quota <= 0`、缺失，或 `quota_enabled=false`）时给 `{name:"积分", unit:"积分", display:"未提供额度数据"}` | `src/quota.mjs`（`quotaWindowOf` 末分支） | 新增 | 已加 |
| 三个接口全部失败时抛错，由宿主显示错误 | `src/quota.mjs`（`usage`） | 一致 | 不动 |
| 单位词按渠道原文：`积分` | `src/quota.mjs` 的 `CREDIT_WINDOW_NAME`/`CREDIT_UNIT` | 一致 | 不动 |

## 4. 登录

| 结论 | 代码落点 | 一致或不一致 | 处理 |
|---|---|---|---|
| 浏览器登录入口 `https://workrally.qq.com/ps-login?source=client`（`login.md` §3、§8） | `src/login.mjs:27`（`BROWSER_LOGIN_METHOD`） | 一致 | 补 `labels: {en, zh}` |
| Cookie 名 `koa:sess`、`zaccesstoken`、`zuid`、`zdeviceid` 及 `.sig`（`login.md` §4） | `src/login.mjs:13`（`COOKIE_NAMES`） | 一致 | 不动 |
| 本机导入读 Cookie 库，四级只读（`login.md` §12） | `src/login.mjs:470`（`importFromLocal`） | 一致 | 不动 |
| 账号名取企业内 `self.name`，`uid` 为 `<账号 id>:<企业 id>`（`login.md` §11） | `src/login.mjs`（`accountOf`/`accountNameOf`） | 一致 | 不动 |
| 导入接受 magpie 导出 JSON 与 Cookie 串，返回数组（skill 1.3） | `src/login.mjs:510`（`importAccounts`）、`index.mjs:109` 起的 `auth.import` | 一致 | 补 `importFroms: {en, zh}` |
| 卡片动作 `导出账号` 需要 `labels`/`confirms` 多语言（skill 1.3 卡片动作规则） | `src/export-accounts.mjs:8`（`EXPORT_ACTION`） | 不一致（0.1.3 只有中文 `label`/`confirm`） | 已改：补 `labels` 与 `confirms` 的 en/zh |

## 5. 任务（图像 / 视频 / 语音）

| 结论 | 代码落点 | 一致或不一致 | 处理 |
|---|---|---|---|
| 目录 `TaskTrafficOrchestrator/GetTaskModelList`，请求 `{model_capabilities:[...]}`（`task-models.md` §1） | `src/models.mjs`（`fetchTaskModels`） | 一致 | 不动 |
| 生图提交走 `TaskGateway/BatchSubmitTask`，轮询 `GetTask` 后取资产（`task-models.md` §6.1） | `src/tasks.mjs:469`（`generateImages`） | 一致 | 不动 |
| 视频 `POST /v1/videos` 立即返回 `queued`；参考图 304、首尾帧 303、默认 302（`task-models.md` §6.2、`host-video.md` §3） | `src/tasks.mjs:556`（`createVideo`）、`src/tasks.mjs:795`（`getVideo`）、`src/tasks.mjs:833`（`videoContent`） | 一致 | 不动 |
| 语音 `text_to_audio`，能力 12/106 共 2 个可用（`task-models.md` §3.3、§6.3） | `src/tasks.mjs:714`（`speech`） | 一致 | 不动 |
| 参考图以 data URL 直传 `graph_input`，未经上游验证（README 已知限制） | `src/tasks.mjs`（`generateImages`/`createVideo`） | 一致（未实测） | 不动，保留"未实测"表述 |
| 宿主不轮询视频，由插件在 POST 时返回 queued（`host-video.md` §6） | `src/tasks.mjs:556` | 一致 | 不动 |

## 6. 未验证与风险

- `x-magpie-effort` → `reasoning_effort` 的正确性未实测：本机账号积分耗尽，所有真实调用返回 402 `insufficient_quota`。
- `-external` 模型带档位是刻意保留的原生差异；若上游拒绝该字段，退回"按客户端策略清空"。
- 聊天模型不输出 `cost`/`rate`：目录的积分单价与宿主 `cost`（美元/百万 token）单位不同，价格只在 README 说明「按积分计费，单价见客户端」。

## 7. 宿主核对（2026-12-11）

| 项 | 结果 |
|---|---|
| `magpie quota --json` | workrally 窗口 `{"name":"积分","balance":0,"unit":"积分","balanceText":"0"}`，无 `display:"不限额"`；宿主在插件窗口上补 `used:0`、`remaining:100`、`spent:0`。`magpie providers` 行显示 `● signed in as baijiu`、`24 of 62 models · fetched just now`，无错误状态 |
| `plugin-providers.json`（`magpie provider models workrally` 后由宿主重写） | 64 条；8 条聊天模型 `cost` 全为 `null`、`rate` 全为 0、`free` 全为 false（插件不输出价格字段，宿主落默认值；本渠道没有 `inputPricePerM === 0` 的模型）；`variants`：`deepseek-v4.1-flash-official` `["low","high","max"]`，两个 `glm-5.3-*-external` `["max","high","low"]`，其余空；无 `disabled` 字段 |
| `magpie provider models workrally` | `24 exposed of 62 from workrally`（64 条含 2 个 TTS，宿主不计入 provider 模型数；默认只暴露前 24 条） |

`variants` 只有 3 条非空：目录里只有这 3 条下发 `reasoning_effort.options`；原生客户端同样只对这 3 条显示档位选择器（`models.md` §1.4，`main.js:1880` 的 `buildBuiltinModels`）。

