# WorkRally 原生行为对齐

结论四值：已对齐 / 不适用 / 宿主限制 / 未对齐。证据取自 `文件:行号`、接口字段名或 `docs/reverse/workrally/` 小节。

| 维度 | 上游行为 | 插件行为 | 结论 |
|---|---|---|---|
| 会话生命周期 | thread 建一次复用，每轮一次 POST（`chat-protocol.md` §2） | 每次采样独立 POST，凭 Cookie 会话（`src/chat.mjs`） | 已对齐 |
| 流式中发消息 | `turn/steer`、`turn/queue/*`、`turn/interrupt`（`main.js:4040:29141`） | 宿主无 steer 通道；取消跟随 `signal` 断流（`src/chat.mjs`） | 宿主限制 |
| 会话标题 | 客户端生成 | 插件不管标题 | 不适用 |
| 历史与上下文 | 每轮全量 messages，客户端压缩（`main.js:4346:5000`） | 原样转发宿主 `messages` | 已对齐 |
| 附件 | 图片走 `image_url`；文件拍平为文本（`kernel :48:5628`） | 图片透传；文件块由宿主拍平 | 宿主限制 |
| thinking | delta `reasoning_content` 增量（`chat-protocol.md` §4） | SSE 原样转发（`src/chat.mjs`） | 已对齐 |
| 模型目录 | 聊天目录 8 条（`models.md` §1）；任务目录 62 条（24 图像 + 30 视频 + 8 音频，`task-models.md` §3） | 共 64 条：8 聊天 + 24 图像 + 30 视频 + 2 TTS（`src/models.mjs`） | 已对齐 |
| 音色克隆与音乐生成 | 任务目录另含能力 14（音色克隆、苏宝音乐）4 条与 15（音乐生成）2 条 | 不列出。`/v1/audio/speech` 只接文字转语音，宿主 `capabilities.output` 没有音色克隆与音乐生成类型，无法表示（`src/models.mjs`） | 宿主限制 |
| 视频模型名称 | 客户端供应商编辑器显示模型名 | 条目带 `name`，但宿主供应商编辑器只显示 id；宿主没有视频名称表（filmNames），属宿主限制 | 宿主限制 |
| 额度 | `total_quota`、`used_amount`、`reset_cycle`（`quota-tasks.md` A5） | 有总量给 `limit`/`amount`/`used`；`used_amount` 缺失不给 `used`；只有余额给 `balance`/`balanceText`；`span` 只挂在带 `limit` 的窗口（`src/quota.mjs`） | 已对齐 |
| 错误与重试 | 401 信封 `code:"401"`、403 `code:"403"`、429 限流（`chat-protocol.md` §1） | 200 信封 401 映射 401 expired；402 映射 kept；不设插件重试（`src/http.mjs`） | 已对齐 |
| 会话管理 | 新建、改名、关闭、置顶在客户端 | 插件不实现 | 宿主限制 |
| 未用到的网关方法 | embedding、rerank、agent/stream、memory、skillhub、zenvfx（`endpoints.json`） | 只实现 llmproxy 聊天；其它路径 400，白名单只放行 `/api/llmproxy/`、`/zenstudio/api/`、`/zenvfx/api/`（`index.mjs`） | 不适用 |

## 本期新增

| 项 | 状态 | 证据 |
|---|---|---|
| 视频通道 | 已对齐：`POST /v1/videos` 返回 id；参考图→`reference_to_video`+304，首尾帧→`image_to_video`+303，其余→`image_to_video`+302；`GET /v1/videos/{id}` 查状态，`GET /v1/videos/{id}/content` 取字节；宿主不轮询（`host-video.md` §3、§6） | `src/tasks.mjs` |
| 音频通道 | 已对齐：`POST /v1/audio/speech` 走 `text_to_audio`，2 个 TTS 可用；能力 14/15 不列出（`task-models.md` §3.3） | `src/tasks.mjs` 的 `speech`；`src/models.mjs` |

## 性能基线

桩 `fetch` 返回 `tests/fixtures/*`，逐次 `process.hrtime.bigint()` 计时，n=200、预热 20，本机 Windows。命令：`node <临时 bench 脚本>`（仓库外，逐个模块 import 后 `measure()`）。p50：`listModels` 0.94 ms、`chat` 本地 0.03 ms、`usage` 0.08 ms；首轮基线 0.904 / 0.022 / 0.152 ms。

## 已知差距

- 并发无值：全档调用返回 HTTP 402 `insufficient_quota`，未取得样本（`acceptance.md` 第 6 行）。
- 插件不设本地超时，只跟随宿主 `signal`（`src/tasks.mjs`）。
