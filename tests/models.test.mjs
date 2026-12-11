import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { listModels, _internal as modelsInternal } from "../src/models.mjs"

const DESKTOP_CATALOG = readFileSync(new URL("./fixtures/desktop-models.raw.json", import.meta.url), "utf8")
const TASK_CATALOG = readFileSync(new URL("./fixtures/task-models.response.json", import.meta.url), "utf8")

const FELL_BACK_WHY = Symbol.for("magpie.fellBackWhy")

const originalFetch = globalThis.fetch
let restoreFetch = null

const AUTH = { cookie: "koa:sess=a; zaccesstoken=b" }

function jsonResponse(text) {
  return new Response(text, { status: 200, headers: { "content-type": "application/json; charset=utf-8" } })
}

function stubCatalog({ task }) {
  const routes = {
    "GET /api/wuji/desktopModels": () => jsonResponse(DESKTOP_CATALOG),
    "POST /zenstudio/api/trpc/TaskTrafficOrchestrator/GetTaskModelList": () => task,
  }
  globalThis.fetch = async (input, init = {}) => {
    const request = new Request(input, init)
    const key = `${request.method} ${new URL(request.url).pathname}`
    const route = routes[key]
    if (!route) throw new Error(`未预期的请求：${key}`)
    return route()
  }
  restoreFetch = () => {
    globalThis.fetch = originalFetch
  }
}

afterEach(() => {
  restoreFetch?.()
  restoreFetch = null
})

test("模型目录是以真实 id 为键的对象，键不含下标", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = await listModels({ auth: AUTH })
  assert.equal(Array.isArray(models), false)
  const keys = Object.keys(models)
  assert.equal(keys.length, 64)
  for (const key of keys) {
    assert.equal(models[key].id, key, `键 ${key} 与条目 id ${models[key].id} 不一致`)
    assert.equal(/^\d+$/.test(key), false, `键不应是纯数字下标：${key}`)
  }
  assert.equal(models["hy4-flash"].api.id, "hy4-flash")
  assert.equal(models["ttrqp3crkr"].api.id, "ttrqp3crkr")
})

test("目录总数 64，图像 24，视频 30，TTS 2，不含音色克隆与音乐条目", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = Object.values(await listModels({ auth: AUTH }))
  assert.equal(models.length, 64)
  assert.equal(models.filter((model) => model.capabilities.output.image === true).length, 24)
  assert.equal(models.filter((model) => model.capabilities.output.video === true).length, 30)
  const audio = models.filter((model) => model.capabilities.output.audio === true)
  assert.deepEqual(audio.map((model) => model.id).sort(), ["p9n5s51633", "zquqqkc036"])
  assert.equal(models.filter((model) => model.disabled === true).length, 0)
  for (const id of ["nt9j5tt6jl", "2wty8lhla4", "qzqubc4q6c", "vr03vp8kpk", "gz53r6xcxu", "jtj5xffx6s"]) {
    assert.equal(models.some((model) => model.id === id), false, `能力 14/15 的 ${id} 不应列出`)
  }
})

test("可读 id 直接当名称且不带 tag；不可读 id 无名称时才带未命名 tag", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = Object.values(await listModels({ auth: AUTH }))
  for (const model of models) {
    assert.ok(model.name.trim().length > 0, `${model.id} 名称为空`)
    const mustTag = modelsInternal.isOpaqueId(model.id) && model.name === model.id
    assert.equal("tag" in model, mustTag, `${model.id} 的 tag 与判据不一致（名称 ${model.name}）`)
  }
  const miniMax = models.find((model) => model.id === "MiniMax-M4")
  assert.equal(miniMax.name, "MiniMax-M4")
  assert.equal("tag" in miniMax, false)
  assert.deepEqual(models.filter((model) => model.tag === "未命名").map((model) => model.id), [])

  const opaque = modelsInternal.chatModelEntry({ id: "kqu2ixwuz3", contextLength: 1000, maxOutputTokens: 100 })
  assert.equal(opaque.name, "kqu2ixwuz3")
  assert.equal(opaque.tag, "未命名")

  const readable = modelsInternal.chatModelEntry({
    id: "Seedream-5.5",
    name: "Seedream-5.5",
    contextLength: 1000,
    maxOutputTokens: 100,
  })
  assert.equal(readable.name, "Seedream-5.5")
  assert.equal("tag" in readable, false)

  const readableWithBonus = modelsInternal.chatModelEntry({ id: "贝宝-3", contextLength: 1000, maxOutputTokens: 100 })
  assert.equal(readableWithBonus.name, "贝宝-3")
  assert.equal("tag" in readableWithBonus, false)
})

test("图像模型 output.image 为 true 且不带 limit", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = Object.values(await listModels({ auth: AUTH }))
  const images = models.filter((model) => model.capabilities.output.image === true)
  assert.ok(images.length > 0)
  for (const model of images) {
    assert.equal("limit" in model, false, `${model.id} 不应有 limit`)
    assert.equal(model.api.url, "/v1/images/generations")
  }
})

test("视频模型 output.video 为 true", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = Object.values(await listModels({ auth: AUTH }))
  const videos = models.filter((model) => model.capabilities.output.video === true)
  assert.ok(videos.length > 0)
  for (const model of videos) assert.equal(model.api.url, "/v1/videos")
})

test("TTS 条目走 /v1/audio/speech 且无 limit；能力 14/15 条目不出现", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = await listModels({ auth: AUTH })
  for (const id of ["p9n5s51633", "zquqqkc036"]) {
    const entry = models[id]
    assert.ok(entry, `缺少 TTS 条目 ${id}`)
    assert.equal(entry.capabilities.output.audio, true)
    assert.deepEqual(entry.modalities.output, ["audio"])
    assert.equal(entry.api.url, "/v1/audio/speech")
    assert.equal("limit" in entry, false)
    assert.equal("disabled" in entry, false)
  }
  for (const id of ["nt9j5tt6jl", "gz53r6xcxu", "jtj5xffx6s", "2wty8lhla4", "qzqubc4q6c", "vr03vp8kpk"]) {
    assert.equal(models[id], undefined, `能力 14/15 的 ${id} 不应出现`)
  }
})

test("聊天模型视觉按实测覆盖", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = await listModels({ auth: AUTH })
  assert.equal(Object.keys(models).length, 64)
  assert.equal(models["hy4"].capabilities.input.image, true)
  assert.equal(models["minimax-m3-external"].capabilities.input.image, false)
  assert.ok(models["hy4"].limit.context > 0)
})

test("doubao 输出上限取实测 33115", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = await listModels({ auth: AUTH })
  assert.equal(models["doubao-seed-2-0-lite-260428"].limit.output, 33115)
})

test("任务目录失败时回退 8 条聊天模型并标注原因", async () => {
  stubCatalog({ task: new Response("", { status: 500 }) })
  const models = await listModels({ auth: AUTH })
  assert.equal(Array.isArray(models), false)
  assert.equal(Object.keys(models).length, 8)
  assert.equal(models[FELL_BACK_WHY], "任务模型目录获取失败，仅显示聊天模型")
})
