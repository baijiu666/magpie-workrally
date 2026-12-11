import { SERVER } from "./manifest.mjs"
import { RallyError, failureFromResponse, request, trpc } from "./http.mjs"

const CHAT_MODELS_PATH = "/api/wuji/desktopModels"
const CHAT_COMPLETION_URL = "/api/llmproxy/chat/completions"
const IMAGE_GENERATION_URL = "/v1/images/generations"
const VIDEO_GENERATION_URL = "/v1/videos"
const AUDIO_SPEECH_URL = "/v1/audio/speech"
const OPENAI_COMPATIBLE = "@ai-sdk/openai-compatible"
const TASK_MODEL_CAPABILITIES = [1, 2, 4, 5, 6, 16, 19, 101, 12, 106]
const IMAGE_CAPABILITIES = new Set([1, 2])
const VIDEO_CAPABILITIES = new Set([4, 5, 6, 16, 19, 101])
const SPEECH_CAPABILITIES = new Set([12, 106])
const UNNAMED_TAG = "未命名"
const UNMEASURED_LIMIT_TAG = "限额未实测"
const CONSERVATIVE_LIMIT = Object.freeze({ context: 32000, output: 4096 })
const REASONING_EFFORTS = Object.freeze(["minimal", "low", "medium", "high", "xhigh", "max"])
const TASK_MODEL_SERVICE = "TaskTrafficOrchestrator"
const TASK_MODEL_METHOD = "GetTaskModelList"

const MEASURED_OUTPUT_TOKENS = Object.freeze({
  "hy4-flash": 19499,
  hy4: 64000,
  "deepseek-v4.1-flash-official": 128000,
  "doubao-seed-2-0-lite-260428": 33115,
  "glm-5.3-flash-external": 107888,
  "glm-5.3-external": 32000,
  "minimax-m3-external": 128000,
  "MiniMax-M4": 60000,
})

const MEASURED_VISION = Object.freeze({
  "hy4-flash": true,
  hy4: true,
  "deepseek-v4.1-flash-official": true,
  "doubao-seed-2-0-lite-260428": true,
  "glm-5.3-flash-external": true,
  "glm-5.3-external": false,
  "minimax-m3-external": false,
  "MiniMax-M4": true,
})

function positiveInteger(value) {
  const number = Number(value)
  return Number.isInteger(number) && number > 0 ? number : 0
}

function toBooleanFlag(value) {
  return value === true || value === 1 || value === "true" || value === "1"
}

const BARE_TOKEN_ID = /^[0-9a-z]+$/
const DIGIT_ONLY_ID = /^\d+$/
const READABLE_ID_MARKER = /[-_.\sA-Z\u3400-\u9fff\uf900-\ufaff]/
const BARE_TOKEN_MIN_LENGTH = 6

function isOpaqueId(value) {
  const text = String(value ?? "").trim()
  if (!text || READABLE_ID_MARKER.test(text)) return false
  if (!BARE_TOKEN_ID.test(text)) return false
  return DIGIT_ONLY_ID.test(text) || text.length >= BARE_TOKEN_MIN_LENGTH
}

function firstSentence(text) {
  const value = String(text ?? "").trim()
  if (!value) return ""
  return value.split(/[。！？!?\n]/)[0].trim()
}

function modelNameOf(row, id) {
  const candidates = [
    row?.web_show_name,
    row?.name,
    row?.en_name,
    firstSentence(row?.描述 ?? row?.describe ?? row?.description),
  ]
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue
    const value = candidate.trim()
    if (!value) continue
    if (value === id && isOpaqueId(id)) continue
    return { name: value }
  }
  return isOpaqueId(id) ? { name: id, tag: UNNAMED_TAG } : { name: id }
}

function freeMarkOf(row) {
  const inputPrice = row?.inputPricePerM
  if (inputPrice === null || inputPrice === undefined || inputPrice === "") return {}
  return Number(inputPrice) === 0 ? { free: true } : {}
}

function reasoningEffortsOf(row) {
  if (!toBooleanFlag(row?.supportsReasoning)) return []
  const options = row?.reasoning_effort?.options
  if (!Array.isArray(options)) return []
  const efforts = []
  for (const option of options) {
    const effort = typeof option === "string" ? option.trim().toLowerCase() : ""
    if (!REASONING_EFFORTS.includes(effort) || efforts.includes(effort)) continue
    efforts.push(effort)
  }
  return efforts
}

function chatModelEntry(row) {
  const id = String(row?.id ?? "").trim()
  if (!id) return null
  const listedContext = positiveInteger(row?.contextLength)
  const listedOutput = MEASURED_OUTPUT_TOKENS[id] ?? positiveInteger(row?.maxOutputTokens)
  const vision = MEASURED_VISION[id] ?? toBooleanFlag(row?.supportsImages)
  const { name, tag } = modelNameOf(row, id)
  const efforts = reasoningEffortsOf(row)
  const entry = {
    id,
    name,
    api: { id, url: CHAT_COMPLETION_URL, npm: OPENAI_COMPATIBLE },
    limit: {
      context: listedContext || CONSERVATIVE_LIMIT.context,
      output: listedOutput || CONSERVATIVE_LIMIT.output,
    },
    capabilities: {
      reasoning: efforts.length > 0,
      toolcall: toBooleanFlag(row?.supportsTools),
      attachment: false,
      input: { text: true, image: vision },
      output: { text: true },
    },
    ...freeMarkOf(row),
  }
  if (efforts.length > 0) entry.variants = Object.fromEntries(efforts.map((effort) => [effort, {}]))
  const effectiveTag = !listedContext || !listedOutput ? UNMEASURED_LIMIT_TAG : tag
  if (effectiveTag) entry.tag = effectiveTag
  return entry
}

function capabilityNumbersOf(row) {
  if (!Array.isArray(row?.capabilities)) return []
  return row.capabilities.map(Number).filter((value) => Number.isFinite(value))
}

function audioModelEntry(id, name) {
  return {
    id,
    name,
    api: { id, url: AUDIO_SPEECH_URL, npm: OPENAI_COMPATIBLE },
    capabilities: {
      reasoning: false,
      toolcall: false,
      attachment: false,
      input: { text: true },
      output: { audio: true, text: false },
    },
    modalities: { output: ["audio"] },
  }
}

function taskModelEntry(row) {
  const id = String(row?.id ?? "").trim()
  if (!id) return null
  const capabilities = capabilityNumbersOf(row)
  const isImage = capabilities.some((value) => IMAGE_CAPABILITIES.has(value))
  const isVideo = capabilities.some((value) => VIDEO_CAPABILITIES.has(value))
  const isSpeech = capabilities.some((value) => SPEECH_CAPABILITIES.has(value))
  if (!isImage && !isVideo && !isSpeech) return null
  const { name, tag } = modelNameOf(row, id)
  const entry = isImage
    ? {
        id,
        name,
        api: { id, url: IMAGE_GENERATION_URL, npm: OPENAI_COMPATIBLE },
        capabilities: {
          reasoning: false,
          toolcall: false,
          attachment: false,
          input: { text: true },
          output: { image: true, text: false },
        },
        modalities: { output: ["image"] },
      }
    : isVideo
      ? {
          id,
          name,
          api: { id, url: VIDEO_GENERATION_URL, npm: OPENAI_COMPATIBLE },
          capabilities: {
            reasoning: false,
            toolcall: false,
            attachment: false,
            input: { text: true },
            output: { video: true, text: false },
          },
          modalities: { output: ["video"] },
        }
      : audioModelEntry(id, name)
  if (tag) entry.tag = tag
  return entry
}

function parseJson(text) {
  try {
    return JSON.parse(String(text ?? ""))
  } catch {
    return null
  }
}

async function fetchChatModels({ auth, signal }) {
  const response = await request({ auth, path: CHAT_MODELS_PATH, method: "GET", baseURL: SERVER, signal })
  if (!response.ok) throw failureFromResponse(response, parseJson(await response.text().catch(() => "")))
  const payload = await response.json().catch(() => null)
  const code = Number(payload?.code ?? 0)
  if (Number.isFinite(code) && code !== 0) throw failureFromResponse(response, payload)
  const rows = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : []
  const entries = rows.map(chatModelEntry).filter(Boolean)
  if (entries.length === 0) throw new RallyError("模型目录为空", { status: 502, code: "empty_catalog" })
  return entries
}

function taskModelRows(payload) {
  const response = payload?.response && typeof payload.response === "object" ? payload.response : payload
  return Array.isArray(response?.models) ? response.models : []
}

async function fetchTaskModels({ auth, signal }) {
  const payload = await trpc({
    auth,
    service: TASK_MODEL_SERVICE,
    method: TASK_MODEL_METHOD,
    body: { model_capabilities: TASK_MODEL_CAPABILITIES },
    signal,
  })
  const entries = taskModelRows(payload).map(taskModelEntry).filter(Boolean)
  if (entries.length === 0) throw new RallyError("任务模型目录为空", { status: 502, code: "empty_catalog" })
  return entries
}

function modelsById(models) {
  return Object.fromEntries(models.map((model) => [model.id, model]))
}

export async function listModels({ auth, signal }) {
  const chatModels = await fetchChatModels({ auth, signal })
  try {
    const taskModels = await fetchTaskModels({ auth, signal })
    return modelsById([...chatModels, ...taskModels])
  } catch (error) {
    if (signal?.aborted) throw error
    const models = modelsById(chatModels)
    models[Symbol.for("magpie.fellBack")] = true
    models[Symbol.for("magpie.fellBackWhy")] = "任务模型目录获取失败，仅显示聊天模型"
    return models
  }
}

export const _internal = {
  chatModelEntry,
  taskModelEntry,
  audioModelEntry,
  isOpaqueId,
  modelNameOf,
  modelsById,
  reasoningEffortsOf,
  chatModelsPath: CHAT_MODELS_PATH,
  taskModelCapabilities: TASK_MODEL_CAPABILITIES,
  speechCapabilities: [...SPEECH_CAPABILITIES],
  reasoningEfforts: [...REASONING_EFFORTS],
  conservativeLimit: CONSERVATIVE_LIMIT,
  unnamedTag: UNNAMED_TAG,
  unmeasuredLimitTag: UNMEASURED_LIMIT_TAG,
  measuredOutputTokens: MEASURED_OUTPUT_TOKENS,
  measuredVision: MEASURED_VISION,
}
