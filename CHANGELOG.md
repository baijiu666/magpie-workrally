# 更新记录

## 0.1.3 — 2026-12-11

修正模型分类显示：音色克隆与音乐生成不再混在「文字转语音」下面。

改了什么：

- `src/models.mjs`：音频只保留能力 12/106 的文字转语音（`p9n5s51633`、`zquqqkc036`），`output: { audio: true, text: false }`。
- `src/models.mjs`：能力 14（音色克隆、苏宝音乐）与 15（音乐生成）的 6 个模型不列出。`/v1/audio/speech` 只接文字转语音，宿主 `capabilities.output` 没有这两类输出，无法表示；原先标 `disabled: true` 仍会出现在「文字转语音」分组。
- `src/models.mjs`：`TASK_MODEL_CAPABILITIES` 去掉 14/15，不再请求无用条目。
- `src/models.mjs`：新增 `isOpaqueId`。判据由「`name` 不得等于 `id`」改为「名称是否可读」：只含小写字母与数字、长度 ≥6 的裸串，或纯数字 id 视为不可读；含 `-`、`_`、`.`、空格、大写字母或中文的 id 视为可读。候选名称等于 id 时，仅当 id 不可读才跳过；`MiniMax-M4`、`Seedream-5.5`、`贝宝-3` 这类可读 id 直接显示为名称，不再挂 `tag: "未命名"`。只有不可读 id 且无候选名称时才保留 id 并打 `未命名` tag。
- 模型总数 70 → 64：8 聊天 + 24 图像 + 30 视频 + 2 TTS。
- `tests/models.test.mjs`、`tests/properties.test.mjs`、`scripts/check.mjs` 同步：总数 64、音频 2、能力 14/15 条目为 0、名称非空、不可读 id 无候选时带 `未命名` tag、可读 id 不带 tag、新增名称属性测试 600 例；`scripts/check.mjs` 跳过 `.agents` 工作树副本。
- `README.md`、`docs/parity.md`、`docs/reverse/workrally/acceptance.md`、`docs/reverse/workrally/task-models.md`、`docs/reverse/workrally/parity.md` 同步口径；`docs/parity.md` 增两行宿主限制（音色克隆与音乐生成、视频模型只显示 id）。

验证：

```bash
node --test "tests/*.test.mjs"    # 78 项通过
node scripts/check.mjs .          # 通过 133 · 失败 0
```

## 0.1.2 — 2026-12-11

账号卡片改显示昵称：`accountId` 从 `uid:corpId` 改为 `userInfo.corp.self.name`，`uid` 改为稳定 id `<账号 id>:<企业 id>`。本机导入不再依赖 `copyFileSync` 复制 Cookie 库。

改了什么：

- `src/login.mjs` 的 `accountOf()`：`accountId` 取昵称，昵称缺失时取稳定 id 前 8 位；`uid` 取 `<userInfo.corp.self.id>:<userInfo.corp.id>`，两者只有其一时取有的那个。
- `accountNameOf()` 取值顺序按 `corp.self.name` → 顶层 `self.name` → `corp.name` → `profile.nickname`。
- `src/login.mjs` 的 Cookie 读取按顺序尝试，任一步成功即返回：`bun:sqlite` 只读直开（宿主首选）→ `node:sqlite` 只读直开 → `sqlite3 -json "file:…?mode=ro"` 只读查询 → `readFileSync` 读字节到临时副本再用前两种只读打开（不再用 `copyFileSync`）。临时副本在 `finally` 删除；不删 WAL、不以读写方式打开原库、不关闭客户端。四种方式全失败时错误文案列出已尝试方式，并提示关闭客户端后重试或改用浏览器登录。
- `src/export-accounts.mjs` 导出键从 `accountId` 改为 `uid`（无 `uid` 时退回 `accountId`），同名昵称的多个账号不再互相覆盖。
- `tests/login.test.mjs` 改断言并新增昵称缺失、昵称优先级两项，新增「EBUSY 时改用后续只读方式」「全部直读失败时内存副本读到数据并删临时目录」「四种方式全失败的错误文案」三项；新增 `tests/fixtures/account.raw.json`（`workrally-reverse/live/account.raw.json` 的 `userInfo` 原样）；新增 `tests/export.test.mjs`。
- `docs/reverse/workrally/login.md` 新增第 11 节「账号字段映射（实现口径）」与第 12 节「Cookie 库读取顺序与客户端占用（实测）」。

原因：宿主 `internal/plugin/host.js` 的 `whoOf` 用 `accountId` 当账号卡片标题、`uidOf` 用 `uid` 做去重，旧实现把两者都写成厂商 id，卡片显示 `01em80qfviehwsohoben39q:3wmxy08kjt7tku6h5ne47pg`；宿主跑在 Bun 上，`import("node:sqlite")` 不可用，只能退回复制 Cookie 库，客户端占用该文件时 `copyFileSync` 抛 `EBUSY`。

迁移：旧账号行（`accountId=uid:corpId`、`uid=uid`）不满足宿主 `renamedBy` 的改名条件，改版后导入会多出一行；一次性 `magpie plugin logout workrally` 后重新导入即可。详见 login.md 第 11 节。

验证：

```bash
node --test "tests/*.test.mjs"    # 76 项通过
node scripts/check.mjs .          # 通过 128 · 失败 0
```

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
