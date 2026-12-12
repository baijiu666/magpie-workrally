# magpie-workrally

把 WorkRally 接入 magpie。运行期纯 HTTP，不启动常驻浏览器。

## 能力

- 聊天：8 个聊天模型，OpenAI 兼容 SSE 字节原样透传，流式补 `stream_options.include_usage`（`src/chat.mjs`）。
- 生图：`POST /v1/images/generations`，24 个图像模型，提交→轮询→取资产（`src/tasks.mjs`）。
- 视频：30 个视频模型。`POST /v1/videos` 起任务，`GET /v1/videos/{id}` 查状态，`GET /v1/videos/{id}/content` 取字节。
- 语音：`POST /v1/audio/speech`，2 个 TTS 模型，返回 `audio/*` 字节。
- 嵌入与重排序：`POST /v1/embeddings`（3 个模型）与 `POST /v1/rerank`（上游无模型 id），转 `src/retrieval.mjs`。
- 额度：「今日免费额度」（`Billing/Pricing` + 哨兵模型 `hym2apfiwy`，60 秒缓存）与 `Billing/GetCorpTotalQuota`、`Billing/GetBalance`、`Billing/GetCorpQuotaMode`（`src/quota.mjs`）。
- 登录：浏览器登录 + 从本机导入（一键读取，`src/login.mjs`）；导出账号写 `~/Downloads/magpie-workrally-accounts-<时间戳>.json`（0600，跳过失效账号）。

## 使用

1. 在 magpie 里添加本插件。
2. 登录：从本机导入点一下自动读取；从文件导入选择 JSON 或粘贴 Cookie 串。也可用「浏览器登录」。
3. 选模型聊天。生图、视频、语音、嵌入由宿主按模型能力路由到插件。

## 模型与计费

目录共 67 条：8 聊天 + 24 图像 + 30 视频 + 2 TTS + 3 嵌入（`src/models.mjs`）。54 条媒体模型（24 图像 + 30 视频）不写 `limit`，宿主不读（`reconcile.md` §9）。能力码与端点路径只在 `src/config.mjs`。

- 聊天目录 `GET /api/wuji/desktopModels`；任务目录 `TaskTrafficOrchestrator/GetTaskModelList`（图像能力 1/2，视频 4/5/6/16/19/101，`task-models.md` §3）。
- 音频只列能力 12/106 的文字转语音（`p9n5s51633`、`zquqqkc036`）；能力 14（音色克隆、苏宝音乐）与 15（音乐生成）的 6 条不列，宿主没有对应输出类型。
- 名称依次取 `web_show_name`、`name`、`en_name`、描述整段；候选等于 id 时只有不可读 id（小写字母数字裸串 ≥6 位或纯数字）才跳过。
- 提醒 tag：缺限额 `tag:"限额未实测"`、无名称 `tag:"未命名"`；一个条目只放一个 tag。
- 价格：按积分计费，界面显示倍率 `rate = max(inputPricePerM / 66.66, 0.01)`，与客户端公式一致（`main-Cn3QhKuG.js:5272:57855`）。不提供 `cost`（宿主按美元/百万 token 渲染，单位不同）；`inputPricePerM === 0` 给 `free: true`，不给 `rate`。
- 推理档位：目录 `reasoning_effort.options` 输出为 `variants`；宿主选中的档位经 `x-magpie-effort` 写入请求体 `reasoning_effort`（未实测）。
- 额度：优先显示「今日免费额度」（`activity_quotas` 里 `cycle==="day"` 的项：`amount`=已用、`limit`=总量、`used`=百分比，`mode==="credit"` 时带 `free: true`；`amount` 或 `used` 缺失、`amount<=0` 时不显示）。单窗口不设 `pool`，界面直接显示「今日免费额度」；只有同一 `unit` 出现 2 个窗口时才设中文 `pool`（`免费额度`/`余额`），显示为「免费额度 · 今日免费额度」与「余额 · 积分」，避免宿主编入 `pool · name` 前缀。余额 0 不再出余额窗口；余额 > 0 额外出余额窗口。没有免费额度时按 skill 8.2 七行判定：余额 0 如实显示 0；余额窗口必带 `balanceText`（有渠道显示文本取原文并去掉「剩余」「积分」字样，没有时用纯数字文本），界面显示「积分 0」；无余额且 `total_quota>0` 时画条（`amount` 缺省取 `limit - remaining`，剩余大于总量取 0）；`limit=0` 给「已用尽」或「无可用额度」；`limit<0` 给「未设上限」；全缺失给「未提供额度数据」（`src/quota.mjs`）。
- 实测：嵌入 `text-embedding-ada-002`、`text-embedding-3-small` 返回 1536 维，`bge-large-zh` 返回 1024 维；`hy4` 视觉 true，`minimax-m3-external` false；`doubao-seed-2-0-lite-260428` 输出上限 33115。
- 并发：没有 `maxConcurrency`；真实调用返回 HTTP 402 `insufficient_quota`，未取得样本。

## 未验证

- 并发：聊天与任务真实调用全部返回 402，没有成功样本。
- 推理档位：`x-magpie-effort` → `reasoning_effort` 未实测，账号积分耗尽。
- 重排序成功响应：上游连接被拒，只实测到错误形状。
- 参考图直传：data URL 直接写进 `graph_input`；桌面端先传 COS 再发 `asset://`，上游是否接受未验证。
- 真实账号导出：只验证格式、0600 与跳过失效账号的逻辑。

## 已知问题

- 402：本机账号积分余额 0，聊天、图像、视频、语音均返回 `insufficient_quota`。
- rerank 上游 `venus.serving.venus-skill-reranker-workrally` 连接被拒（连续 5 次），插件转 502 并附原文。
- Cookie 独占：WorkRally 运行期间 Chromium 独占 `%APPDATA%\WorkRally\Network\Cookies`，四种只读方式都打不开（`login.md` §12）。
- 视频模型只显示 id；图像/视频模型占用聊天列表名额（宿主 #2792）。
- 额度：`total_quota=-1` 表示企业未设额度上限，不等于不限额，也不表示有积分。
- 嵌入 `limit.output` 写 1：嵌入没有生成 token 上限，该值只满足宿主字段必填。

## 绕过

- Cookie 库被占用：关闭 WorkRally 客户端后重新点「从本机导入」，或改用「浏览器登录」。
- 401 与 402：插件分别回 `X-Magpie-Sign-In: expired` 与 `kept`，由宿主决定换账号；插件不本地重试，也不改写 429/5xx。
- 视频宿主不轮询：`POST /v1/videos` 返回 `queued`，之后用 `GET /v1/videos/{id}` 查状态。
- 余额 0 时嵌入仍可用：`/v1/embeddings` 实测 200，可验证登录与网络。
- 通用代理只放行 `/api/llmproxy/`、`/zenstudio/api/`、`/zenvfx/api/`，其它路径返回 400。

## 风险

- 导出文件含有效登录凭据：权限 0600，仍应视为密码。
- 依赖宿主私有文件 `plugin-auth.json`：结构未承诺稳定，`magpie data move` 会改路径。
- 参考图以 data URL 直传：大图会让请求体膨胀，上游可能拒绝。
- 本机导入依赖 DPAPI/Keychain/secret-tool：换机器或换 Windows 用户后无法解密。

## 测试

```bash
node --test "tests/*.test.mjs"
node scripts/check.mjs .
node --check index.mjs
node scripts/bench.mjs
```

`tests/` 覆盖清单、入口、登录、错误映射、额度、模型、聊天、任务，以及 11 条属性不变量（每条 600 例）。结果见 `CHANGELOG.md` 与 `docs/parity.md`。

## 许可

MIT。
