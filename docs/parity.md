# WorkRally 原生行为对齐

结论四值：已对齐 / 不适用 / 宿主限制 / 未对齐。证据取自 `文件:行号`、接口字段名或 `docs/reverse/workrally/` 小节。

| 维度 | 桌面端行为 | 插件行为 | 差距 | 结论 |
|---|---|---|---|---|
| 会话生命周期 | thread 建一次复用，每轮一次 POST（`chat-protocol.md` §2） | 每次采样独立 POST，凭 Cookie 会话（`src/chat.mjs:55`） | 无：宿主每次采样独立请求，插件不维护 thread | 已对齐 |
| 流式中发消息 | `turn/steer`、`turn/queue/*`、`turn/interrupt`（`main.js:4040:29141`） | 宿主无 steer 通道；取消跟随 `signal` 断流（`src/chat.mjs:59-71`） | 无 steer/queue/interrupt 通道，只能取消整个请求 | 宿主限制 |
| 会话标题 | 客户端生成 | 插件不管标题 | 无：标题由宿主生成 | 不适用 |
| 历史与上下文 | 每轮全量 messages，客户端压缩（`main.js:4346:5000`） | 原样转发宿主 `messages`（`src/chat.mjs:63`） | 无压缩；宿主已裁剪上下文 | 已对齐 |
| 附件 | 图片走 `image_url`；文件拍平为文本（`kernel :48:5628`） | 图片透传；文件块由宿主拍平（`src/models.mjs:122`） | 非图片附件拿不到文件内容（`README.md` 已知问题） | 宿主限制 |
| thinking | delta `reasoning_content` 增量（`chat-protocol.md` §4） | SSE 原样转发（`src/chat.mjs:81`） | 无 | 已对齐 |
| 模型目录 | 聊天目录 8 条（`models.md` §1）；任务目录 62 条（24 图像 + 30 视频 + 8 音频，`task-models.md` §3）；嵌入 3 条（`models.md` §2.2、§4） | 共 67 条：8 聊天 + 24 图像 + 30 视频 + 2 TTS + 3 嵌入（`src/models.mjs:260`）。聊天模型不输出 `cost`/`rate`，非免费模型带 `tag: "积分计费"`（`src/models.mjs:127-131`）；`inputPricePerM === 0` 时给 `free: true` 且不带 tag；档位用 `variants`，缺限额给保守值 `32000/4096` 并标 `限额未实测` | 上游音频目录含能力 14/15 的 6 条，宿主无对应输出类型，不列（见 `reconcile.md` §2） | 已对齐 |
| 推理档位 | 目录 `reasoning_effort.options`，`-external` 客户端强制清空（`models.md` §1.4） | 按目录顺序输出 `variants`；`-external` 不清空（插件请求直达上游，不经客户端规范化）。宿主选中档位经 `x-magpie-effort` 写入请求体 `reasoning_effort`（`src/models.mjs:91-99`、`src/chat.mjs:26-31`） | 刻意保留：`-external` 档位不清空（`reconcile.md` §2） | 不适用 |
| 图像/视频模型与聊天列表 | 客户端按能力分组，图像/视频不进聊天下拉 | 宿主把图像/视频模型也算进聊天模型列表（宿主 #2792）；插件照目录列出，分组由宿主决定（`src/models.mjs:178`） | 分组位置由宿主决定，插件不改目录 | 宿主限制 |
| 音色克隆与音乐生成 | 任务目录另含能力 14（音色克隆、苏宝音乐）4 条与 15（音乐生成）2 条 | 不列出。`/v1/audio/speech` 只接文字转语音，宿主 `capabilities.output` 没有音色克隆与音乐生成类型，无法表示（`src/models.mjs:177-216`） | 宿主无对应输出类型，能力存在但不可接 | 宿主限制 |
| 视频模型名称 | 客户端供应商编辑器显示模型名 | 条目带 `name`，但宿主供应商编辑器只显示 id；宿主没有视频名称表（filmNames）（`src/models.mjs:201-212`） | 界面只能看到 id | 宿主限制 |
| 额度 | `Billing/GetBalance` 是积分余额主源；`GetCorpTotalQuota` 是总量；`GetCorpQuotaMode` 给 `quota_enabled`（`quota-tasks.md` A5，第 76–83 行） | 按 skill 8.2 七行判定：余额窗口优先；无余额且 `limit>0` 画条（`amount`+`limit`）；`limit=0` 给「已用尽」/「无可用额度」；`limit<0` 给「未设上限」；全缺失给「未提供额度数据」；只有 used/amount 不出窗口。`balanceText` 只用渠道原文（`src/quota.mjs:73-93`） | 无 | 已对齐 |
| 错误与重试 | 401 信封 `code:"401"`、403 `code:"403"`、429 限流（`chat-protocol.md` §1） | 200 信封 401 映射 401 expired；402 映射 kept；不设插件重试（`src/http.mjs:150-173`） | 不重试：由宿主决定重试与换账号 | 已对齐 |
| 会话管理 | 新建、改名、关闭、置顶在客户端 | 插件不实现 | 宿主管理会话 | 宿主限制 |
| 网关方法 | embedding `POST /api/embeddingproxy/embeddings`、rerank `POST /api/embeddingproxy/rerank`；agent/stream、memory、skillhub、zenvfx（`endpoints.json`） | 宿主 `/v1/embeddings`、`/v1/rerank` 已分派到上游通道（`src/retrieval.mjs:54`、`src/retrieval.mjs:100`、`index.mjs:71-72`）；rerank 上游无模型 id，插件不作为模型条目。其它路径 400，白名单只放行 `/api/llmproxy/`、`/zenstudio/api/`、`/zenvfx/api/`（`src/config.mjs:28`） | 无：两个端点均已实现并实测 | 已对齐 |

## 本期新增

| 项 | 结论 | 证据 |
|---|---|---|
| 视频通道 | 已对齐：`POST /v1/videos` 返回 id；参考图→`reference_to_video`+304，首尾帧→`image_to_video`+303，其余→`image_to_video`+302；`GET /v1/videos/{id}` 查状态，`GET /v1/videos/{id}/content` 取字节；宿主不轮询（`host-video.md` §3、§6） | `src/tasks.mjs` |
| 音频通道 | 已对齐：`POST /v1/audio/speech` 走 `text_to_audio`，2 个 TTS 可用；能力 14/15 不列出（`task-models.md` §3.3） | `src/tasks.mjs` 的 `speech`；`src/models.mjs` |
| 聊天价格与档位 | 已对齐：价格不映射（目录单价是积分，宿主 `cost` 是美元/百万 token，单位不同）；非免费聊天模型统一带 `tag: "积分计费"`；`variants` 来自 `desktopModels`；宿主选中档位写入 `reasoning_effort`（未实测，账号 402） | `src/models.mjs:101-131`、`src/chat.mjs:26-31`；`reconcile.md` §1–§2 |
| 嵌入 | 已对齐，实测证据：`text-embedding-ada-002` 与 `text-embedding-3-small` 均返回 200 且 `data[0].embedding` 为 1536 维，`bge-large-zh` 返回 200、1024 维、上游 `model:"default"`；插件把 `object:"embedding"` 归一为 `list`（`reconcile.md` §6.1 四行实测表） | `src/models.mjs`、`src/retrieval.mjs` |
| 能力码与端点 | 已对齐：能力码与路径只在 `src/config.mjs`，`models.mjs`、`tasks.mjs`、`tests`、`scripts/check.mjs` 全部从它读取 | `src/config.mjs` |
| 重排序 | 已对齐（协议）：宿主 `/v1/rerank` 转 `POST /api/embeddingproxy/rerank`，body 只有 `{query, documents}`；实测 5 次均为 200 + 业务错误，上游原文 `code:-1`、`message` 含 `executing POST http://venus.serving.venus-skill-reranker-workrally/v1/rerank` 与 `Connection refused (Connection refused)`；插件转 502 并附原文（`reconcile.md` §6.1） | `src/retrieval.mjs:100-140` |
| 额度上限与余额 | 已对齐：`total_quota=-1` 只表示企业未设额度上限，展示以 `Billing/GetBalance` 余额为准；余额 0 如实显示 0 | `src/quota.mjs:73-93`；`reconcile.md` §3 |

## 性能基线

命令：`node scripts/bench.mjs`（本机 Windows，Node 22；桩 `fetch` 返回 `tests/fixtures/*`；`listModels` 50 次、`chat` 到发出请求 100 次、`usage` 100 次，输出 p50/p95）。

2026-12-11 实测（连续四轮取末轮）：

| 指标 | 次数 | p50 | p95 |
|---|---|---|---|
| `listModels` | 50 | 0.78 ms | 1.47 ms |
| `chat` 到发出请求 | 100 | 0.05 ms | 0.11 ms |
| `usage` | 100 | 0.09 ms | 0.23 ms |

四轮 p50 区间：`listModels` 0.77–0.99 ms、`chat` 0.05–0.06 ms、`usage` 0.09–0.15 ms；p95 区间：1.41–1.89 / 0.10–0.15 / 0.21–0.25 ms。0.1.6 之前的口径为 n=200、预热 20（0.94 / 0.03 / 0.08 ms），本表改由 `scripts/bench.mjs` 复现。

## 无效请求审计

（Skill 11.1 第 7–9 条）逐场景列出上游网络调用。插件不发探测请求，不防抖；每个调用都有消费点。

| 场景 | 网络调用 | 用途 | 是否被使用 | 处置 |
|---|---|---|---|---|
| 聊天一次采样 | `POST /api/llmproxy/chat/completions` | 生成回答 | 是：SSE 原样返回宿主（`src/chat.mjs:59`） | 保留；单请求只有 1 个上游调用 |
| 打开模型列表 | `GET /api/wuji/desktopModels` | 聊天目录 | 是：8 条聊天模型（`src/models.mjs:226`） | 保留 |
| 打开模型列表 | `POST /zenstudio/api/trpc/TaskTrafficOrchestrator/GetTaskModelList` | 图像/视频/TTS 目录 | 是：56 条任务模型（`src/models.mjs:243`） | 保留；失败时回退聊天+嵌入并标注原因 |
| 额度卡片 | `Billing/GetCorpTotalQuota` | 总额度、已用、剩余 | 是：无余额时画条（`src/quota.mjs:97`） | 保留 |
| 额度卡片 | `Billing/GetCorpQuotaMode` | `quota_enabled`、`reset_cycle` | 是：`quota_enabled === false` 时 `limit` 按缺失（`src/quota.mjs:113`） | 保留 |
| 额度卡片 | `Billing/GetBalance` | 积分余额（主源） | 是：余额窗口（`src/quota.mjs:107`） | 保留；失败时其余两个接口仍可用 |
| 登录/账号校验 | `GET /zenstudio/api/user` | 身份、昵称、`uid`、`corpId` | 是：登录成功判定与账号字段（`src/login.mjs:163-169`） | 保留；只在登录与导入时调用，聊天请求不重复调用 |
| 生图报价 | `Billing/Pricing` | 桌面端按任务参数询价（`quota-tasks.md` A1） | 否：宿主不展示报价，插件不调用 | 不实现；宿主界面没有报价位置，调用只会增加一次网络请求 |
| 任务详情 | `TaskGateway/GetTask` | 轮询任务状态 | 是：生图/视频轮询（`src/tasks.mjs`） | 保留 |
| 任务资产 | `TvShortSeries/GetPersonAssets` | 资产 URL、宽高、时长 | 是：任务输出取 `download_url`（`src/tasks.mjs`） | 保留 |

结论：聊天、模型列表、额度三条链路没有未消费的调用；`Billing/Pricing` 明确不调用。

## 已知差距

- 并发无值：全档调用返回 HTTP 402 `insufficient_quota`，未取得样本（`acceptance.md` 第 6 行）。
- 插件不设本地超时，只跟随宿主 `signal`（`src/tasks.mjs`）。
- 推理档位与 `reasoning_effort` 未实测：账号积分耗尽，无法发真实请求。
- rerank 成功响应未实测：上游 `venus.skill-reranker` 返回连接被拒（`reconcile.md` §6.1）。
- 输出上限 `glm-5.3-external` 32000 是保守值；其余聊天模型上限按实测或目录（`src/models.mjs`）。
