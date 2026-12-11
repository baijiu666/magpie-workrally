# magpie-workrally

把 WorkRally 接入 magpie。运行期纯 HTTP，不启动常驻浏览器。

## 能力

- 聊天：8 个聊天模型，OpenAI 兼容 SSE 字节原样透传，流式补 `stream_options.include_usage`（`src/chat.mjs`）。
- 生图：`POST /v1/images/generations`，24 个图像模型，提交→轮询→取资产（`src/tasks.mjs` 的 `generateImages`）。
- 视频：30 个视频模型。`POST /v1/videos` 起任务，`GET /v1/videos/{id}` 查状态，`GET /v1/videos/{id}/content` 取字节（`src/tasks.mjs`）。
- 语音：`POST /v1/audio/speech`，2 个 TTS 模型，返回 `audio/*` 字节（`src/tasks.mjs` 的 `speech`）。
- 额度：`Billing/GetCorpTotalQuota`、`Billing/GetBalance`、`Billing/GetCorpQuotaMode`（`src/quota.mjs`）。
- 登录：浏览器登录 + 从本机导入（一键读取本机客户端登录态，`src/login.mjs`）。
- 导出账号：卡片动作写到 `~/Downloads/magpie-workrally-accounts-<时间戳>.json`，POSIX 0600。

## 使用

1. 在 magpie 里添加本插件。
2. 登录：从本机导入点一下自动读取；从文件导入选择 JSON 或粘贴 Cookie 串。也可用「浏览器登录」。
3. 选模型聊天。生图、视频、语音由宿主按模型能力路由到插件。

## 模型与计费

目录共 64 条：8 聊天 + 24 图像 + 30 视频 + 2 TTS（`src/models.mjs`）。

- 聊天目录：`GET /api/wuji/desktopModels`。
- 任务目录：`TaskTrafficOrchestrator/GetTaskModelList`；图像能力 1/2，视频能力 4/5/6/16/19/101（`docs/reverse/workrally/task-models.md` §3）。
- 音频：只列能力 12/106 的文字转语音，2 个可用（`p9n5s51633`、`zquqqkc036`），走 `/v1/audio/speech`。
- 能力 14（音色克隆、苏宝音乐）与 15（音乐生成）的 6 个模型不列出：`/v1/audio/speech` 只接文字转语音，宿主没有音色克隆与音乐生成的输出类型，无法表示。
- 名称：依次取 `web_show_name`、`name`、`en_name`、描述首句。候选名称等于 id 时，只有 id 不可读（小写字母数字裸串 ≥6 位或纯数字）才跳过；`MiniMax-M4` 这类含连字符或大写的可读 id 直接当名称，不打 `tag`。全部候选不可用且 id 不可读时才保留 id 并加 `tag: "未命名"`（`src/models.mjs` 的 `isOpaqueId` 与 `modelNameOf`）。
- 输出上限按实测：`doubao-seed-2-0-lite-260428` 写 33115（`src/models.mjs` 的 `MEASURED_OUTPUT_TOKENS`）。
- 视觉按实测：`hy4` 写 true，`minimax-m3-external` 写 false。
- 价格：不提供 `cost`/`rate`。目录的 `inputPricePerM`/`outputPricePerM`/`cacheReadPricePerM`/`cacheWritePricePerM` 是渠道积分单价，宿主 `cost` 按美元/百万 token 渲染与统计，单位不同，故不映射。按积分计费，单价见客户端；`inputPricePerM === 0` 时给 `free: true`。
- 推理档位：目录 `reasoning_effort.options` 输出为 `variants`；没有合法档位的模型 `reasoning: false`。宿主选中的档位经 `x-magpie-effort` 写入请求体 `reasoning_effort`（未实测，见已知限制）。
- 额度：以 `Billing/GetBalance` 的积分余额为准，余额 0 如实显示 0；无余额且 `total_quota>0`、`quota_enabled!==false` 时按总量画条，不写 `span`/`display`；都没有时显示「未提供额度数据」（`src/quota.mjs`）。`total_quota=-1` 只表示企业未设上限，不是「不限额」。
- 计费：积分计费；额度窗口单位为「积分」。
- 并发：没有 `maxConcurrency`；全档真实调用返回 HTTP 402 `insufficient_quota`，未取得并发样本。

## 已知限制

- 积分计费：没有套餐、到期、自动续费；额度只有积分窗口。
- 额度上限与余额：`total_quota=-1` 表示企业未设额度上限，不等于不限额，也不表示有积分。展示以余额为准；本机账号余额 0，真实调用返回 402 `insufficient_quota`。
- 图像/视频模型占用聊天列表名额：宿主把图像/视频模型也算进聊天模型列表（宿主 #2792），插件照目录列出，分组由宿主决定。
- 无并发值：账号积分耗尽，未取得任何成功调用样本。
- 推理档位与 `reasoning_effort` 未实测：账号积分耗尽，无法发真实请求。
- 登录失效是 HTTP 200 信封 `{"code":401,"msg":"登录失效，请重新登录！"}`；插件映射为 401 与 `X-Magpie-Sign-In: expired`（`src/http.mjs`）。
- 额度不足映射为 402 与 `X-Magpie-Sign-In: kept`（`src/http.mjs`）。
- `glm-5.3-external` 输出上限 32000 是保守值，未实测到 128K。
- 参考图以 data URL 直传 `graph_input`，未经上游验证；桌面端先传 COS 再发 `asset://`，直传是否被接受未知。
- 宿主不轮询视频。插件在 `POST /v1/videos` 立即返回 `status: queued`。
- 视频模型在供应商编辑器里只显示 id。插件条目带 `name`，但宿主没有视频名称表（`filmNames`），界面上看不到名称。这是宿主限制（`docs/parity.md`）。
- 目录未下发 `contextLength`/`maxOutputTokens` 的聊天模型用保守值 32000/4096，并标 `tag: "限额未实测"`。
- 本机导入三端：Windows DPAPI/AES-256-GCM、macOS Keychain/AES-128-CBC、Linux secret-tool/AES-128-CBC；其它平台返回明确失败项。
- 附件：图片走 `image_url`；非图片由宿主拍平成文本，插件拿不到文件内容。
- 通用代理只放行 `/api/llmproxy/`、`/zenstudio/api/`、`/zenvfx/api/`，其它路径返回 400。

## 测试

```bash
node --test "tests/*.test.mjs"
node scripts/check.mjs .
node --check index.mjs
```

`tests/` 覆盖清单、入口、登录、错误映射、额度、模型、聊天、任务，以及 5 条属性不变量（每条 600 例）。结果见 `CHANGELOG.md` 与 `docs/parity.md`。

## 许可

MIT。
