# 更新记录

## 0.1.1 — 2026-12-11

修正宿主契约错误：`provider.models` 必须返回以模型 id 为键的对象，不返回数组。

改了什么：

- `src/models.mjs` 的 `listModels()` 内部继续按数组构造，返回前用 `modelsById()` 转成 `Object.fromEntries(models.map((model) => [model.id, model]))`。
- 回退标记 `Symbol.for("magpie.fellBack")` 与 `Symbol.for("magpie.fellBackWhy")` 改设在返回的对象上。
- `index.mjs` 的 `provider.models` 直接把 `listModels()` 返回值交给宿主，不转数组。
- `scripts/check.mjs` 与 `tests/models.test.mjs` 改按对象读取；新增「键等于条目 id」「键不含纯数字下标」断言。
- `tests/properties.test.mjs` 新增不变量：模型映射的键恒等于条目真实 id，600 例随机。

原因：宿主 `internal/plugin/host.js:2775` 用 `Object.entries` 遍历 `provider.models`，返回数组时键是 `"0"`、`"1"`，`{ ...m, id: k }` 把真实 id 覆盖成下标。线上后果：`plugin-providers.json` 里 `"id":"0"`、`"apiId":"hy4-flash"`，界面把下标显示在模型名后。

验证：

```bash
node --test "tests/*.test.mjs"    # 68 项通过
node scripts/check.mjs .          # 通过 126 · 失败 0
```

## 0.1.0 — 2026-12-11

首个版本。

逆向来源：

- `workrally-0.9.27-win-x64-setup.exe`，313225544 字节，NSIS 3 Unicode（electron-builder）。
- asar 全量提取，201 条接口；结论见 `docs/reverse/workrally/`。

改了什么：

- 入口 `index.mjs` 装配 `config`、`auth`、`provider` 三个钩子；请求入口在 `auth.loader` 返回对象内，顶层不再有 `fetch` 钩子。
- 聊天 SSE 字节原样透传，补 `stream_options.include_usage`，剥 `-failover-` 后缀；不再改写响应头（删除 `x-workrally-upstream-model`）。
- 模型目录 70 条：8 聊天 + 24 图像 + 30 视频 + 8 音频；音频中 2 个 TTS（能力 12/106）可用，6 个能力 14/15 模型标 `disabled`。
- 新增音频通道 `POST /v1/audio/speech`，`graph_template` 为 `text_to_audio`，返回 `audio/*` 字节。
- 视频 `mode` 分支：参考图 → `reference_to_video` + 304；首帧+尾帧 → `image_to_video` + 303；其余 → `image_to_video` + 302；`enable_sound` 缺省 `true`。
- 生图单张失败整体返回 502 `{"error":{"message":"图片生成失败：…","type":"api_error"}}`。
- 输出上限按实测：`doubao-seed-2-0-lite-260428` 写 33115；`glm-5.3-external` 写保守 32000（未实测到 128K）。
- 额度读三个接口；`used_amount` 缺失时不给 `used`；`span` 只挂在带 `limit` 的窗口。
- 402 实测形态：`{"error":{"message":"企业积分余额不足，请联系管理员充值","type":"insufficient_quota","code":"2011"}}`（`workrally-reverse/live/errors/402-insufficient-quota.json`）。
- 生图 `POST /v1/images/generations`；视频三段式 `POST /v1/videos`、`GET /v1/videos/{id}`、`GET /v1/videos/{id}/content`。
- 轮询只在 `signal.aborted` 时停止，退避 2s→×2→10s。
- 通用代理白名单：只转发 `/api/llmproxy/`、`/zenstudio/api/`、`/zenvfx/api/`，其它路径返回 400。
- 新增 `tests/`、`scripts/check.mjs`、`README.md`、`docs/parity.md`。
- 0.1.0 未发布前修正「从本机导入」为一键读取：点一下直接读本机客户端登录态，不再弹 Cookie 输入框；「从文件导入」接受 magpie 导出的账号 JSON 或 Cookie 串。

性能基线（本机 Windows，桩 fetch 返回 fixture，n=200、预热 20）：p50 `listModels` 0.94 ms、`chat` 本地 0.03 ms、`usage` 0.08 ms。

验证：

```bash
node --test "tests/*.test.mjs"    # 61 项通过
node scripts/check.mjs .          # 通过 123 · 失败 0（1 项提交前跳过）
node --check index.mjs
```
