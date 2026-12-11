import { existsSync, readFileSync, readdirSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { basename, join, relative, resolve } from "node:path"
import { pathToFileURL } from "node:url"

const ROOT = resolve(process.argv[2] ?? ".")
const failures = []
const checks = []
const notes = []

function expect(condition, label, reason) {
  checks.push({ label, ok: Boolean(condition) })
  if (!condition) failures.push(`${label} ｜ ${reason}`)
}

function note(text) {
  notes.push(text)
}

function readJson(path) {
  return JSON.parse(readFileSync(path, "utf8"))
}

function lineHits(text, needle, allow = () => false) {
  const hits = []
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.includes(needle)) return
    if (allow(line)) return
    hits.push(index + 1)
  })
  return hits
}

const pkgPath = join(ROOT, "package.json")
expect(existsSync(pkgPath), "package.json 存在", "插件必须是 npm 包")
const pkg = existsSync(pkgPath) ? readJson(pkgPath) : {}
const magpie = pkg.magpie ?? {}
const providers = magpie.providers ?? {}
const providerIds = Object.keys(providers)

expect(pkg.type === "module", "type 是 module", "宿主用 import() 加载")
expect(/^\d+\.\d+\.\d+/.test(String(pkg.version ?? "")), "version 是语义化版本", "否则更新检测失效")

expect(typeof magpie.name === "string" && magpie.name.trim().length > 0, "magpie.name 存在", "已安装列表要显示")
expect(Buffer.byteLength(String(magpie.name ?? ""), "utf8") <= 80, "magpie.name ≤ 80 字节", "超出会被截断")
if (providerIds.length === 1) {
  const only = providers[providerIds[0]]
  expect(magpie.name === only.name, "单 provider 时 magpie.name 等于 providers.<id>.name", `清单内不一致：${magpie.name} / ${only.name}`)
}

for (const [label, icon] of [
  ["magpie.icon", magpie.icon],
  ["providers.<id>.icon", providerIds.length === 1 ? providers[providerIds[0]].icon : undefined],
]) {
  if (icon === undefined) continue
  expect(
    String(icon).startsWith("data:image/") || String(icon).startsWith("https://"),
    `${label} 是 data URI 或 https`,
    "其它形式会被丢弃",
  )
  expect(Buffer.byteLength(String(icon), "utf8") <= 1024 * 1024, `${label} ≤ 1MB`, "超限会被丢弃")
}

if (magpie.maxConcurrency !== undefined) {
  const value = magpie.maxConcurrency
  expect(Number.isInteger(value) && value >= 1 && value <= 1000, "magpie.maxConcurrency 是 1–1000 整数", `当前 ${value}`)
}
expect(magpie.carries === undefined, "无已作废的 magpie.carries", "宿主不读这个字段")

expect(providerIds.length > 0, "有 magpie.providers", "渠道元数据唯一来源")
for (const id of providerIds) {
  const provider = providers[id] ?? {}
  expect(typeof provider.name === "string" && provider.name.trim().length > 0, `providers.${id}.name 存在`, "缺显示名")
  expect(String(provider.website ?? "").startsWith("https://"), `providers.${id}.website 以 https:// 开头`, `当前 ${provider.website}`)
  expect(provider.id === id, `providers.${id}.id 与键一致`, "id 要同时用于账号库与路由")
}

const entryPath = join(ROOT, "index.mjs")
let plugin = null
if (existsSync(entryPath)) {
  try {
    plugin = (await import(pathToFileURL(entryPath).href)).default
    expect(Boolean(plugin), "入口有默认导出", "加载不到插件")
    expect(typeof plugin?.server === "function", "默认导出的 server 是函数", "宿主按 server() 装配钩子")
  } catch (error) {
    expect(false, "入口能被 import", String(error?.message ?? error))
  }
} else {
  expect(false, "index.mjs 存在", "入口文件缺失")
}

let hooks = null
if (typeof plugin?.server === "function") {
  try {
    hooks = plugin.server()
    expect(typeof hooks?.config === "function", "server 返回 config 钩子", "官网依赖 config 写入")
    expect(hooks?.fetch === undefined, "server 顶层没有 fetch 钩子", "宿主只用 loader 内的 fetch")
    if (typeof hooks?.auth?.loader === "function") {
      const loaded = await hooks.auth.loader(async () => ({ cookie: "koa:sess=a; zaccesstoken=b" }))
      expect(typeof loaded?.fetch === "function", "auth.loader 返回 fetch", "请求入口在 loader 内")
    } else {
      expect(false, "auth.loader 是函数", "请求入口缺失")
    }
  } catch (error) {
    expect(false, "server() 能在空参数上调用", String(error?.message ?? error))
  }
}

if (hooks?.config) {
  const cfg = {}
  hooks.config(cfg)
  for (const [id, provider] of Object.entries(providers)) {
    expect(cfg.provider?.[id]?.website === provider.website, `config 写入 providers.${id}.website`, `应为 ${provider.website}`)
  }
}

if (hooks?.auth) {
  expect(typeof hooks.auth.provider === "string" && hooks.auth.provider.length > 0, "auth.provider 存在", "账号库按 provider 存")
  expect(providers[hooks.auth.provider] !== undefined, "auth.provider 在清单里", "清单与代码不一致")
  const labels = (hooks.auth.methods ?? []).map((method) => method.label)
  expect(labels.length > 0, "至少一个登录方式", "没有登录入口")
  expect(labels.every((label) => !/夸克|quark|chrome|chromium|edge/i.test(label)), "登录 label 不含浏览器名", `实际：${labels.join("、")}`)
  const browserMethod = (hooks.auth.methods ?? []).find((method) => method.type === "oauth")
  expect(
    typeof browserMethod?.labels?.en === "string" && browserMethod.labels.en.trim().length > 0,
    "浏览器登录带英文 labels",
    "界面按语言取 labels",
  )
  expect(
    typeof hooks.auth.importFroms?.en === "string" && typeof hooks.auth.importFroms?.zh === "string",
    "auth.importFroms 带 en 与 zh",
    "从文件导入的提示按语言显示",
  )
  expect(typeof hooks.auth.import === "function", "实现 auth.import", "多账号导入依赖它")
  if (typeof hooks.auth.import === "function") {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () => new Response("", { status: 500 })
    try {
      const result = await hooks.auth.import(["koa:sess=a; zaccesstoken=b", "koa:sess=c; zaccesstoken=d"])
      expect(Array.isArray(result) && result.length === 2, "auth.import 多账号返回数组", `实际：${JSON.stringify(result)}`)
    } catch (error) {
      expect(false, "auth.import 多账号返回数组", String(error?.message ?? error))
    } finally {
      globalThis.fetch = originalFetch
    }
  }
}

const sources = []
const walk = (dir) => {
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    if (["node_modules", ".git", ".agents", "tests", "docs", "scripts"].includes(item.name)) continue
    const full = join(dir, item.name)
    if (item.isDirectory()) walk(full)
    else if (/\.(mjs|js|cjs)$/.test(item.name)) sources.push(full)
  }
}
walk(ROOT)

for (const file of sources) {
  const text = readFileSync(file, "utf8")
  const shortName = basename(file)
  expect(!/(?:[A-Za-z]:[\\/]{1,2}Users[\\/]{1,2})/.test(text), `${shortName} 无硬编码本机用户路径`, "换机器会失败")
  expect(!/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\./.test(text), `${shortName} 无硬编码 JWT`, "看起来像真的 token")
  expect(!text.includes("plugin-market.json"), `${shortName} 不写 plugin-market.json 缓存`, "宿主自己维护该文件")
}

const displayNameSurface = [join(ROOT, "index.mjs")]
const sourceDirectory = join(ROOT, "src")
if (existsSync(sourceDirectory)) {
  for (const item of readdirSync(sourceDirectory, { withFileTypes: true })) {
    if (!item.isFile() || !/\.mjs$/.test(item.name) || item.name === "manifest.mjs") continue
    displayNameSurface.push(join(sourceDirectory, item.name))
  }
}

for (const [id, provider] of Object.entries(providers)) {
  const displayName = String(provider.name ?? "").trim()
  if (displayName) {
    for (const file of displayNameSurface) {
      if (!existsSync(file)) continue
      const hits = lineHits(readFileSync(file, "utf8"), displayName)
      expect(
        hits.length === 0,
        `${relative(ROOT, file)} 不写死渠道显示名「${displayName}」`,
        `渠道名只能在清单；命中第 ${hits.join("、")} 行`,
      )
    }
  }
  if (provider.website) {
    for (const file of sources) {
      const text = readFileSync(file, "utf8")
      expect(!text.includes(provider.website), `${basename(file)} 不写死官网`, `官网只能在清单：${provider.website}`)
    }
  }
  expect(String(providers[id].website ?? "").length > 0, `providers.${id}.website 存在`, "官网唯一来源")
}

const httpPath = join(ROOT, "src", "http.mjs")
expect(
  existsSync(httpPath) && readFileSync(httpPath, "utf8").includes("${provider.name}"),
  "错误文案取自清单 provider.name",
  "改渠道名要只改清单",
)

const loginPath = join(ROOT, "src", "login.mjs")
const loginText = existsSync(loginPath) ? readFileSync(loginPath, "utf8") : ""
expect(loginText.includes('from "./browser-runtime.mjs"'), "登录模块调用 src/browser-runtime.mjs", "浏览器逻辑只允许一份")
expect(!/exitCode/.test(loginText), "登录不以启动器退出码判定失败", "按浏览器运行时状态判定")
for (const file of sources) {
  const shortName = basename(file)
  if (shortName === "browser-runtime.mjs") continue
  const text = readFileSync(file, "utf8")
  expect(!text.includes("--remote-debugging-port"), `${shortName} 不自建浏览器调试端口`, "只允许 browser-runtime.mjs 启动浏览器")
  expect(!/\bspawn\s*\(/.test(text), `${shortName} 不直接 spawn 子进程`, "浏览器与工具进程走统一模块")
}

const desktopFixture = join(ROOT, "tests", "fixtures", "desktop-models.raw.json")
const taskFixture = join(ROOT, "tests", "fixtures", "task-models.response.json")
if (existsSync(desktopFixture) && existsSync(taskFixture)) {
  const modelsModule = await import(pathToFileURL(join(ROOT, "src", "models.mjs")).href)
  const chatRows = readJson(desktopFixture).data
  const taskRows = readJson(taskFixture).response.models
  const chatEntries = chatRows.map(modelsModule._internal.chatModelEntry).filter(Boolean)
  const imageRows = taskRows.filter((row) => (row.capabilities ?? []).map(Number).some((value) => value === 1 || value === 2))
  const videoRows = taskRows.filter((row) => {
    const capabilities = (row.capabilities ?? []).map(Number)
    if (capabilities.some((value) => value === 1 || value === 2)) return false
    return capabilities.some((value) => [4, 5, 6, 16, 19, 101].includes(value))
  })
  const speechRows = taskRows.filter((row) => {
    const capabilities = (row.capabilities ?? []).map(Number)
    if (capabilities.some((value) => [1, 2, 4, 5, 6, 16, 19, 101].includes(value))) return false
    return capabilities.some((value) => [12, 106].includes(value))
  })
  const unlistedAudioRows = taskRows.filter((row) => {
    const capabilities = (row.capabilities ?? []).map(Number)
    return !capabilities.some((value) => [1, 2, 4, 5, 6, 16, 19, 101, 12, 106].includes(value))
  })

  expect(chatEntries.length === 8, "聊天模型 8 条", `实际 ${chatEntries.length}（docs/reverse/workrally/models.md §1.2）`)
  expect(chatEntries.every((entry) => entry.capabilities.toolcall === true), "全部聊天模型 toolcall 为 true", "实测 8/8 工具（acceptance.md 第 8 行）")
  const visionIds = chatEntries.filter((entry) => entry.capabilities.input.image === true).map((entry) => entry.id)
  expect(visionIds.length === 6, "视觉模型 6/8", `实际 ${visionIds.length}：${visionIds.join("、")}（acceptance.md 第 8 行）`)
  expect(visionIds.includes("hy4"), "hy4 视觉为 true", "声明 false、实测 true（acceptance.md 第 8 行）")
  expect(!visionIds.includes("minimax-m3-external"), "minimax-m3-external 视觉为 false", "实测判 false（acceptance.md 第 8 行）")

  expect(imageRows.length === 24, "图像模型 24 条", `实际 ${imageRows.length}（task-models.md §3.1）`)
  expect(videoRows.length === 30, "视频模型 30 条", `实际 ${videoRows.length}（task-models.md §3.2）`)
  expect(speechRows.length === 2, "TTS 模型 2 条", `实际 ${speechRows.length}（task-models.md §3.3）`)
  expect(unlistedAudioRows.length === 6, "能力 14/15 音频条目 6 条不列出", `实际 ${unlistedAudioRows.length}`)
  expect(
    unlistedAudioRows.every((row) => modelsModule._internal.taskModelEntry(row) === null),
    "能力 14/15 不产出条目",
    "音色克隆与音乐生成没有宿主可表示的输出类型",
  )
  const speechEntries = speechRows.map(modelsModule._internal.taskModelEntry).filter(Boolean)
  expect(speechEntries.length === 2, "TTS 产出 2 条条目", `实际 ${speechEntries.length}`)
  expect(speechEntries.every((entry) => entry.capabilities?.output?.audio === true), "TTS 条目 output.audio 为 true", "宿主按能力路由")
  expect(speechEntries.every((entry) => entry.api?.url === "/v1/audio/speech"), "TTS 条目走 /v1/audio/speech", "能力 12/106")

  const expectedTotal = chatEntries.length + imageRows.length + videoRows.length + speechRows.length
  expect(expectedTotal === 64, "provider.models 总数 64", `实际 ${expectedTotal}（8 聊天 + 24 图像 + 30 视频 + 2 TTS）`)

  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => {
    const request = new Request(input, init)
    const path = new URL(request.url).pathname
    if (path === "/api/wuji/desktopModels") {
      return new Response(readFileSync(desktopFixture, "utf8"), { status: 200, headers: { "content-type": "application/json" } })
    }
    if (path.endsWith("/GetTaskModelList")) {
      return new Response(readFileSync(taskFixture, "utf8"), { status: 200, headers: { "content-type": "application/json" } })
    }
    throw new Error(`未预期的请求：${path}`)
  }
  try {
    const built = await modelsModule.listModels({ auth: { cookie: "koa:sess=a; zaccesstoken=b" } })
    const builtModels = Object.values(built)
    const builtKeys = Object.keys(built)
    const misalignedKeys = builtKeys.filter((key) => built[key].id !== key)
    const indexKeys = builtKeys.filter((key) => /^\d+$/.test(key))
    expect(!Array.isArray(built), "运行时模型目录是以 id 为键的对象", "宿主按 Object.entries 取键，数组下标会顶掉真实 id")
    expect(builtKeys.length === 64, "运行时模型目录 64 条", `实际 ${builtKeys.length}`)
    expect(misalignedKeys.length === 0, "运行时模型键等于条目 id", `不一致：${misalignedKeys.slice(0, 5).join("、")}`)
    expect(indexKeys.length === 0, "运行时模型键不含纯数字下标", `命中：${indexKeys.slice(0, 5).join("、")}`)
    expect(builtModels.filter((entry) => entry.capabilities.output.image === true).length === 24, "运行时图像模型 24 条", "见 task-models.md §3.1")
    expect(builtModels.filter((entry) => entry.capabilities.output.video === true).length === 30, "运行时视频模型 30 条", "见 task-models.md §3.2")
    expect(builtModels.filter((entry) => entry.capabilities.output.audio === true).length === 2, "运行时音频模型 2 条", "见 task-models.md §3.3")
    expect(builtModels.every((entry) => !("disabled" in entry)), "运行时模型不带 disabled 字段", "宿主 Model 没有该字段，只过滤 status=deprecated")
    const chatBuilt = builtModels.filter((entry) => entry.capabilities.output.text === true && entry.capabilities.output.image !== true && entry.capabilities.output.video !== true)
    expect(chatBuilt.length === 8, "运行时聊天模型 8 条", `实际 ${chatBuilt.length}`)
    expect(chatBuilt.every((entry) => entry.limit?.context > 0 && entry.limit?.output > 0), "聊天模型 limit 恒为正", "缺限额用保守值，不再标 disabled")
    expect(chatBuilt.every((entry) => !("cost" in entry)), "聊天模型不输出 cost", "目录单价是渠道积分，宿主 cost 按美元/百万 token")
    expect(chatBuilt.every((entry) => !("rate" in entry)), "聊天模型不输出 rate", "宿主把 rate 当每次请求的信用倍数")
    const zeroPriceIds = chatRows
      .filter((row) => row?.inputPricePerM !== null && row?.inputPricePerM !== undefined && row?.inputPricePerM !== "")
      .filter((row) => Number(row.inputPricePerM) === 0)
      .map((row) => row.id)
    const freeIds = chatBuilt.filter((entry) => "free" in entry).map((entry) => entry.id)
    expect(
      JSON.stringify(freeIds) === JSON.stringify(zeroPriceIds),
      "free 只来自 inputPricePerM === 0",
      `期望 ${JSON.stringify(zeroPriceIds)}，实际 ${JSON.stringify(freeIds)}`,
    )
    const expectedEfforts = Object.fromEntries(
      chatRows.map((row) => {
        const options = Array.isArray(row?.reasoning_effort?.options) ? row.reasoning_effort.options : []
        const reasoning = row?.supportsReasoning === true || row?.supportsReasoning === 1 || row?.supportsReasoning === "1" || row?.supportsReasoning === "true"
        const whitelist = ["minimal", "low", "medium", "high", "xhigh", "max"]
        const efforts = reasoning ? options.map((value) => String(value).toLowerCase()).filter((value, i, all) => whitelist.includes(value) && all.indexOf(value) === i) : []
        return [row.id, efforts]
      }),
    )
    for (const entry of chatBuilt) {
      const expected = expectedEfforts[entry.id] ?? []
      expect(
        JSON.stringify(Object.keys(entry.variants ?? {})) === JSON.stringify(expected),
        `聊天模型 ${entry.id} 的 variants 与目录档位一致`,
        `期望 ${JSON.stringify(expected)}，实际 ${JSON.stringify(Object.keys(entry.variants ?? {}))}`,
      )
      expect(
        entry.capabilities.reasoning === (expected.length > 0),
        `聊天模型 ${entry.id} 的 reasoning 与档位一致`,
        `档位 ${expected.length} 个，reasoning=${entry.capabilities.reasoning}`,
      )
    }
    const withVariants = chatBuilt.filter((entry) => entry.variants && Object.keys(entry.variants).length > 0)
    expect(withVariants.length === 3, "3 个聊天模型带推理档位", `实际 ${withVariants.length}（deepseek-v4.1-flash-official / glm-5.3-flash-external / glm-5.3-external）`)
    const unmeasured = modelsModule._internal.chatModelEntry({ id: "no-limit-model" })
    expect(
      unmeasured.limit?.context === 32000 && unmeasured.limit?.output === 4096 && unmeasured.tag === modelsModule._internal.unmeasuredLimitTag,
      "缺限额的聊天模型给保守值并标限额未实测",
      `实际 ${JSON.stringify({ limit: unmeasured.limit, tag: unmeasured.tag })}`,
    )
    const unnamedEntries = builtModels.filter((entry) => entry.tag === "未命名")
    const unnamedReadableIds = unnamedEntries.filter((entry) => !modelsModule._internal.isOpaqueId(entry.id))
    const missingTagIds = builtModels.filter(
      (entry) => entry.name === entry.id && modelsModule._internal.isOpaqueId(entry.id) && entry.tag !== "未命名",
    )
    expect(
      unnamedEntries.every((entry) => modelsModule._internal.isOpaqueId(entry.id)),
      "未命名条目的 id 都满足 isOpaqueId",
      `可读 id 被标未命名：${unnamedReadableIds.map((entry) => entry.id).slice(0, 5).join("、")}`,
    )
    expect(
      missingTagIds.length === 0,
      "不可读 id 无名称时带未命名 tag",
      `缺少 tag：${missingTagIds.map((entry) => entry.id).slice(0, 5).join("、")}`,
    )
    expect(builtModels.every((entry) => typeof entry.name === "string" && entry.name.trim().length > 0), "运行时每条名称非空", "宿主按 name 显示")
    expect(built["MiniMax-M4"]?.name === "MiniMax-M4" && built["MiniMax-M4"]?.tag === undefined, "MiniMax-M4 正常显示名称且无 tag", `实际：${built["MiniMax-M4"]?.name} / ${built["MiniMax-M4"]?.tag}`)
  } catch (error) {
    expect(false, "运行时模型目录可构建", String(error?.message ?? error))
  } finally {
    globalThis.fetch = originalFetch
  }

  const totalModels = chatEntries.length + imageRows.length + videoRows.length + speechRows.length
  for (const docName of ["docs/parity.md", "README.md"]) {
    const docPath = join(ROOT, ...docName.split("/"))
    const docText = existsSync(docPath) ? readFileSync(docPath, "utf8") : ""
    expect(
      new RegExp(`共\\s*${totalModels}\\s*条`).test(docText),
      `${docName} 写明模型总数 ${totalModels} 条`,
      "文档与代码不一致",
    )
  }
} else {
  expect(false, "测试 fixture 存在", "缺 tests/fixtures/desktop-models.raw.json 或 task-models.response.json")
}

const quotaPath = join(ROOT, "src", "quota.mjs")
if (existsSync(quotaPath)) {
  const quotaModule = await import(pathToFileURL(quotaPath).href)
  const originalFetch = globalThis.fetch
  const quotaEnvelope = (response) =>
    new Response(JSON.stringify({ retCode: 0, error: { code: 0, message: "" }, response }), {
      status: 200,
      headers: { "content-type": "application/json; charset=utf-8" },
    })
  const stubQuota = (routes) => {
    globalThis.fetch = async (input, init = {}) => {
      const request = new Request(input, init)
      return routes[`${request.method} ${new URL(request.url).pathname}`]()
    }
  }
  try {
    stubQuota({
      "POST /zenstudio/api/trpc/Billing/GetCorpTotalQuota": () => quotaEnvelope({ info: { total_quota: -1, used_amount: 0 } }),
      "POST /zenstudio/api/trpc/Billing/GetBalance": () => quotaEnvelope({ balance: 0 }),
      "POST /zenstudio/api/trpc/Billing/GetCorpQuotaMode": () => quotaEnvelope({ info: { reset_cycle: 3, quota_enabled: true } }),
    })
    const balanced = await quotaModule.usage({ auth: { cookie: "a=b" } })
    const balancedWindow = balanced.windows[0] ?? {}
    expect(
      balancedWindow.balance === 0 &&
        balancedWindow.balanceText === "0" &&
        balancedWindow.display !== "不限额" &&
        !("limit" in balancedWindow),
      "余额优先于额度上限：total_quota=-1 且有余额 0 时给数字 0，不给「不限额」",
      `实际 ${JSON.stringify(balanced.windows)}`,
    )

    stubQuota({
      "POST /zenstudio/api/trpc/Billing/GetCorpTotalQuota": () => quotaEnvelope({ info: { total_quota: 100, used_amount: 40 } }),
      "POST /zenstudio/api/trpc/Billing/GetBalance": () => quotaEnvelope({}),
      "POST /zenstudio/api/trpc/Billing/GetCorpQuotaMode": () => quotaEnvelope({ info: { reset_cycle: 3, quota_enabled: true } }),
    })
    const counted = await quotaModule.usage({ auth: { cookie: "a=b" } })
    const countedWindow = counted.windows[0] ?? {}
    expect(
      countedWindow.limit === 100 &&
        countedWindow.amount === 40 &&
        !("span" in countedWindow) &&
        !("display" in countedWindow) &&
        !("balance" in countedWindow),
      "无余额、有总量时画条，不输出 span 与 display",
      `实际 ${JSON.stringify(countedWindow)}`,
    )

    stubQuota({
      "POST /zenstudio/api/trpc/Billing/GetCorpTotalQuota": () => quotaEnvelope({ info: { total_quota: -1 } }),
      "POST /zenstudio/api/trpc/Billing/GetBalance": () => quotaEnvelope({}),
      "POST /zenstudio/api/trpc/Billing/GetCorpQuotaMode": () => quotaEnvelope({ info: { reset_cycle: 3, quota_enabled: true } }),
    })
    const missing = await quotaModule.usage({ auth: { cookie: "a=b" } })
    const missingWindow = missing.windows[0] ?? {}
    expect(
      missingWindow.display === "未提供额度数据" && !("balance" in missingWindow) && !("limit" in missingWindow),
      "无余额且无总量时给「未提供额度数据」",
      `实际 ${JSON.stringify(missing.windows)}`,
    )
  } catch (error) {
    expect(false, "额度窗口可构建", String(error?.message ?? error))
  } finally {
    globalThis.fetch = originalFetch
  }
} else {
  expect(false, "src/quota.mjs 存在", "额度卡片依赖它")
}

const exportPath = join(ROOT, "src", "export-accounts.mjs")
if (existsSync(exportPath)) {
  const { EXPORT_ACTION, EXPORT_ACTION_ID } = await import(pathToFileURL(exportPath).href)
  expect(EXPORT_ACTION?.id === EXPORT_ACTION_ID, "导出动作 id 一致", `实际 ${EXPORT_ACTION?.id}`)
  expect(
    typeof EXPORT_ACTION?.labels?.en === "string" && typeof EXPORT_ACTION?.labels?.zh === "string",
    "导出动作带 en/zh labels",
    "界面按语言取 labels",
  )
  expect(
    typeof EXPORT_ACTION?.confirms?.en === "string" && typeof EXPORT_ACTION?.confirms?.zh === "string",
    "导出动作带 en/zh confirms",
    "确认框按语言显示",
  )
} else {
  expect(false, "src/export-accounts.mjs 存在", "导出账号依赖它")
}

const changelogPath = join(ROOT, "CHANGELOG.md")
if (existsSync(changelogPath)) {
  const sections = readFileSync(changelogPath, "utf8")
    .split(/^## /m)
    .slice(1)
    .filter((section) => section.trim().length > 0)
  expect(sections.length > 0, "CHANGELOG 有版本条目", "至少记录 0.1.0")
  for (const section of sections) {
    const title = section.split(/\r?\n/)[0].trim()
    expect(/验证|node --test|node scripts\/check\.mjs/.test(section), `CHANGELOG ${title} 带验证命令或证据`, "每条结论要有验证")
  }
} else {
  expect(false, "CHANGELOG.md 存在", "交付要写更新记录")
}

const parityPath = join(ROOT, "docs", "parity.md")
expect(existsSync(parityPath), "docs/parity.md 存在", "11 维对齐结论要入库")

try {
  const status = execFileSync("git", ["status", "--short"], { cwd: ROOT, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const untracked = status
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .filter((line) => line.startsWith("??"))
  if (untracked.length > 0) {
    checks.push({ label: "无未跟踪的源码与测试文件（commit 前跳过）", ok: true, skipped: true })
    note(`有 ${untracked.length} 个未跟踪文件，提交前先 git add：${untracked.slice(0, 10).join("、")}`)
  } else {
    checks.push({ label: "无未跟踪的源码与测试文件", ok: true })
  }
} catch {
  checks.push({ label: "git 状态可读（非仓库时跳过）", ok: true, skipped: true })
}

for (const check of checks) console.log(`${check.ok ? (check.skipped ? "○" : "✓") : "✗"} ${check.label}`)
if (notes.length) {
  console.log("\n提示：")
  for (const text of notes) console.log(`  - ${text}`)
}
console.log(`\n通过 ${checks.filter((check) => check.ok).length} · 失败 ${failures.length}`)
if (failures.length) {
  console.log("\n失败明细：")
  for (const failure of failures) console.log(`  - ${failure}`)
  process.exit(1)
}
