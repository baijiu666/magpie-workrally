import test, { afterEach } from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"

import { listModels } from "../src/models.mjs"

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
  assert.equal(keys.length, 70)
  for (const key of keys) {
    assert.equal(models[key].id, key, `键 ${key} 与条目 id ${models[key].id} 不一致`)
    assert.equal(/^\d+$/.test(key), false, `键不应是纯数字下标：${key}`)
  }
  assert.equal(models["hy4-flash"].api.id, "hy4-flash")
  assert.equal(models["ttrqp3crkr"].api.id, "ttrqp3crkr")
})

test("目录总数 70，图像 24，视频 30，TTS 2，disabled 音频 6", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = Object.values(await listModels({ auth: AUTH }))
  assert.equal(models.length, 70)
  assert.equal(models.filter((model) => model.capabilities.output.image === true).length, 24)
  assert.equal(models.filter((model) => model.capabilities.output.video === true).length, 30)
  const audio = models.filter((model) => model.capabilities.output.audio === true)
  assert.equal(audio.length, 8)
  assert.deepEqual(
    audio.filter((model) => !model.disabled).map((model) => model.id).sort(),
    ["p9n5s51633", "zquqqkc036"],
  )
  const disabled = models.filter((model) => model.disabled === true)
  assert.equal(disabled.length, 6)
  for (const model of disabled) assert.equal(model.capabilities.output.audio, true)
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

test("TTS 条目走 /v1/audio/speech 且无 limit，disabled 音频条目为 disabled", async () => {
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
    const entry = models[id]
    assert.ok(entry, `缺少 disabled 音频条目 ${id}`)
    assert.equal(entry.disabled, true)
    assert.equal(entry.capabilities.output.audio, true)
  }
})

test("聊天模型视觉按实测覆盖", async () => {
  stubCatalog({ task: jsonResponse(TASK_CATALOG) })
  const models = await listModels({ auth: AUTH })
  assert.equal(Object.keys(models).length, 70)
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
