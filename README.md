# magpie-workrally

把 WorkRally 接入 magpie。运行期纯 HTTP，不启动常驻浏览器。

## 能力

- 聊天：8 个聊天模型，OpenAI 兼容 SSE 字节原样透传，流式补 `stream_options.include_usage`（`src/chat.mjs`）。
- 生图：`POST /v1/images/generations`，24 个图像模型，提交→轮询→取资产（`src/tasks.mjs` 的 `generateImages`）。
- 视频：30 个视频模型。`POST /v1/videos` 起任务，`GET /v1/videos/{id}` 查状态，`GET /v1/videos/{id}/content` 取字节（`src/tasks.mjs`）。
- 语音：`POST /v1/audio/speech`，2 个 TTS 模型，返回 `audio/*` 字节（`src/tasks.mjs` 的 `speech`）。
- 嵌入：`POST /v1/embeddings`，3 个嵌入模型，转上游 `POST /api/embeddingproxy/embeddings`（`src/retrieval.mjs`）。
- 重排序：`POST /v1/rerank`，上游单端点无模型 id，转 `POST /api/embeddingproxy/rerank`（`src/retrieval.mjs`）。
- 额度：`Billing/GetCorpTotalQuota`、`Billing/GetBalance`、`Billing/GetCorpQuotaMode`（`src/quota.mjs`）。
- 登录：浏览器登录 + 从本机导入（一键读取本机客户端登录态，`src/login.mjs`）。
- 导出账号：卡片动作写到 `~/Downloads/magpie-workrally-accounts-<时间戳>.json`，POSIX 0600；`signIn` 为 `expired` 的账号跳过，消息写「跳过 N 个已失效账号」。

## 使用

1. 在 magpie 里添加本插件。
2. 登录：从本机导入点一下自动读取；从文件导入选择 JSON 或粘贴 Cookie 串。也可用「浏览器登录」。
3. 选模型聊天。生图、视频、语音由宿主按模型能力路由到插件。

## 模型与计费

目录共 67 条：8 聊天 + 24 图像 + 30 视频 + 2 TTS + 3 嵌入（`src/models.mjs`）。能力码与端点路径只在 `src/config.mjs`。

- 聊天目录：`GET /api/wuji/desktopModels`。
- 任务目录：`TaskTrafficOrchestrator/GetTaskModelList`；图像能力 1/2，视频能力 4/5/6/16/19/101（`docs/reverse/workrally/task-models.md` §3）。
- 音频：只列能力 12/106 的文字转语音，2 个可用（`p9n5s51633`、`zquqqkc036`），走 `/v1/audio/speech`。
- 能力 14（音色克隆、苏宝音乐）与 15（音乐生成）的 6 个模型不列出：`/v1/audio/speech` 只接文字转语音，宿主没有音色克隆与音乐生成的输出类型，无法表示。
- 名称：依次取 `web_show_name`、`name`、`en_name`、描述整段（不按句号截断）。候选名称等于 id 时，只有 id 不可读（小写字母数字裸串 ≥6 位或纯数字）才跳过；`MiniMax-M4` 这类含连字符或大写的可读 id 直接当名称。全部候选不可用且 id 不可读时才保留 id 并加 `tag: "未命名"`（`src/models.mjs` 的 `isOpaqueId` 与 `modelNameOf`）。
- 计费提醒：非免费聊天模型统一带 `tag: "积分计费"`；`free: true` 的模型不带任何 `tag`；缺限额的模型带 `tag: "限额未实测"`（一个条目只放一个 tag）。
- 输出上限按实测：`doubao-seed-2-0-lite-260428` 写 33115（`src/models.mjs` 的 `MEASURED_OUTPUT_TOKENS`）。
- 视觉按实测：`hy4` 写 true，`minimax-m3-external` 写 false。
- 价格：不提供 `cost`/`rate`。目录的 `inputPricePerM`/`outputPricePerM`/`cacheReadPricePerM`/`cacheWritePricePerM` 是渠道积分单价，宿主 `cost` 按美元/百万 token 渲染与统计，单位不同，故不映射。按积分计费，单价见客户端；`inputPricePerM === 0` 时给 `free: true`。
- 推理档位：目录 `reasoning_effort.options` 输出为 `variants`；没有合法档位的模型 `reasoning: false`。宿主选中的档位经 `x-magpie-effort` 写入请求体 `reasoning_effort`（未实测，见「未验证」）。
- 额度：按 skill 8.2 七行判定。`Billing/GetBalance` 是积分余额主源，余额 0 如实显示 0，`balanceText` 只用渠道原文；无余额且 `total_quota>0` 时画条并给 `amount`/`limit`；`limit=0` 给「已用尽」或「无可用额度」；`limit<0` 给「未设上限」；全缺失给「未提供额度数据」（`src/quota.mjs`）。
- 并发：没有 `maxConcurrency`；任务与聊天真实调用返回 HTTP 402 `insufficient_quota`，未取得并发样本。
- 嵌入：`text-embedding-ada-002`、`text-embedding-3-small` 返回 1536 维，`bge-large-zh` 返回 1024 维且上游 `model` 为 `default`（实测）。
- 重排序：上游返回 200 业务错误 `Connection refused .../v1/rerank`，成功响应形状未实测。

## 未验证

- 并发：聊天与任务真实调用全部返回 HTTP 402 `insufficient_quota`，没有成功样本，也没有 `maxConcurrency` 依据。
- 推理档位：`x-magpie-effort` → `reasoning_effort` 未实测，账号积分耗尽。
- 重排序成功响应：上游连接被拒，只实测到错误形状。
- 参考图直传：插件把 data URL 直接写进 `graph_input`；桌面端先传 COS 再发 `asset://`，上游是否接受直传未验证。
- 真实账号导出：本机没有执行带凭据的导出；只验证了格式、0600 与跳过失效账号的逻辑。

## 已知问题

- 402：本机账号积分余额 0，真实调用返回 `{"type":"insufficient_quota","code":"2011"}`；聊天、图像、视频、语音均不可用。
- rerank 上游故障：`venus.serving.venus-skill-reranker-workrally` 连接被拒（连续 5 次），插件转 502 并附原文。
- Cookie 独占：WorkRally 运行期间 Chromium 独占 `%APPDATA%\WorkRally\Network\Cookies`，四种只读方式都打不开（`docs/reverse/workrally/login.md` §12）。
- 视频模型只显示 id：插件条目带 `name`，但宿主供应商编辑器没有视频名称表。
- 图像/视频模型占用聊天列表名额：宿主把图像/视频模型也算进聊天模型列表（宿主 #2792），插件照目录列出。
- 额度：`total_quota=-1` 表示企业未设额度上限，不等于不限额，也不表示有积分；展示以余额为准。
- 输出上限：`glm-5.3-external` 写 32000 保守值，未实测到 128K。
- 嵌入 `limit.output` 写 1：嵌入没有生成 token 上限，该值只满足宿主字段必填，宿主不按聊天上限使用。
- 参考图直传未经上游验证（见「未验证」）。
- 附件：图片走 `image_url`；非图片由宿主拍平成文本，插件拿不到文件内容。

## 绕过

- Cookie 库被占用：关闭 WorkRally 客户端后重新点「从本机导入」，或改用「浏览器登录」。四条只读路径与临时副本的失败文案会列出已尝试方式。
- 登录失效（401）与额度不足（402）：插件分别回 `X-Magpie-Sign-In: expired` 与 `kept`，由宿主决定换账号；插件不本地重试，也不改写 429/5xx。
- 视频宿主不轮询：`POST /v1/videos` 立即返回 `status: queued`，之后用 `GET /v1/videos/{id}` 查状态、`GET /v1/videos/{id}/content` 取字节。
- 余额 0 时嵌入仍可用：`/v1/embeddings` 在本机余额 0 的账号上实测 200，可用来验证登录与网络，不必先充值。
- 通用代理：只放行 `/api/llmproxy/`、`/zenstudio/api/`、`/zenvfx/api/`，其它路径返回 400；不提供该接口时宿主直接看到明确错误。

## 风险

- 导出文件含有效登录凭据：文件权限 0600，仍应视为密码，不要提交到仓库或发到聊天工具。
- 依赖宿主私有文件 `plugin-auth.json`：结构未承诺稳定，`magpie data move` 会改路径；读不到或写失败时插件明确报错，不伪造成功。
- 参考图以 data URL 直传：大图会让请求体膨胀，上游可能拒绝或截断。
- 目录单价是渠道积分，宿主 `cost` 是美元/百万 token：插件不映射价格，避免把积分价标成美元。
- 嵌入 `limit.output` 写 1：宿主若按聊天上限展示，会显示 1；插件无法提供真实生成上限。
- 本机导入依赖 DPAPI/Keychain/secret-tool：跨机器或换 Windows 用户后 Cookie 无法解密，必须重新登录。

## 测试

```bash
node --test "tests/*.test.mjs"
node scripts/check.mjs .
node --check index.mjs
node scripts/bench.mjs
```

`tests/` 覆盖清单、入口、登录、错误映射、额度、模型、聊天、任务，以及 5 条属性不变量（每条 600 例）。结果见 `CHANGELOG.md` 与 `docs/parity.md`。

## 许可

MIT。
