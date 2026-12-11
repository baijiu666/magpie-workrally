import { CAPABILITIES, PATHS } from "./config.mjs"
import { SERVER } from "./manifest.mjs"
import { RallyError, failureFromResponse, request, trpc } from "./http.mjs"

const OPENAI_COMPATIBLE = "@ai-sdk/openai-compatible"
const UNNAMED_TAG = "未命名"
const UNMEASURED_LIMIT_TAG = "限额未实测"
const CREDIT_RATE_DIVISOR = 66.66
const MIN_CREDIT_RATE = 0.01
const CONSERVATIVE_LIMIT = Object.freeze({ context: 32000, output: 4096 })
const REASONING_EFFORTS = Object.freeze(["minimal", "low", "medium", "high", "xhigh", "max"])
const TASK_MODEL_SERVICE = "TaskTrafficOrchestrator"
const TASK_MODEL_METHOD = "GetTaskModelList"

const EMBEDDING_MODELS = Object.freeze([
  Object.freeze({ id: "text-embedding-ada-002", context: 8191 }),
  Object.freeze({ id: "bge-large-zh", context: 512 }),
  Object.freeze({ id: "text-embedding-3-small", context: 8191 }),
])

export const DEFAULT_EMBEDDING_MODEL = "text-embedding-ada-002"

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

function modelNameOf(row, id) {
  const description = row?.描述 ?? row?.describe ?? row?.description
  const candidates = [
    row?.web_show_name,
    row?.name,
    row?.en_name,
    typeof description === "string" ? description.trim() : "",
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

function priceMarkOf(row) {
  const inputPrice = row?.inputPricePerM
  if (inputPrice === null || inputPrice === undefined || inputPrice === "") return {}
  const price = Number(inputPrice)
  if (!Number.isFinite(price) || price < 0) return {}
  if (price === 0) return { free: true }
  return { rate: Number(Math.max(price / CREDIT_RATE_DIVISOR, MIN_CREDIT_RATE).toFixed(2)) }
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
  const priceMark = priceMarkOf(row)
  const efforts = reasoningEffortsOf(row)
  const entry = {
    id,
    name,
    api: { id, url: PATHS.chatCompletions, npm: OPENAI_COMPATIBLE },
    limit: {
      context: listedContext || CONSERVATIVE_LIMIT.context,
      output: listedOutput || CONSERVATIVE_LIMIT.output,
    },
    capabilities: {
      reasoning: efforts.length > 0,
      toolcall: toBooleanFlag(row?.supportsTools),
      input: { text: true, image: vision },
      output: { text: true },
    },
    ...priceMark,
  }
  if (efforts.length > 0) entry.variants = Object.fromEntries(efforts.map((effort) => [effort, {}]))
  if (!priceMark.free) {
    const unmeasuredLimit = !listedContext || !listedOutput
    const effectiveTag = tag ?? (unmeasuredLimit ? UNMEASURED_LIMIT_TAG : undefined)
    if (effectiveTag) entry.tag = effectiveTag
  }
  return entry
}

function capabilityNumbersOf(row) {
  if (!Array.isArray(row?.capabilities)) return []
  return row.capabilities.map(Number).filter((value) => Number.isFinite(value))
}

function hasCapability(capabilities, group) {
  return capabilities.some((value) => group.includes(value))
}

function embeddingModelEntry(model) {
  return {
    id: model.id,
    name: model.id,
    api: { id: model.id, url: PATHS.embeddingsHost, npm: OPENAI_COMPATIBLE },
    limit: { context: model.context, output: 1 },
    capabilities: {
      reasoning: false,
      toolcall: false,
      input: { text: true },
      output: { embedding: true, text: false },
    },
  }
}

function embeddingModels() {
  return EMBEDDING_MODELS.map(embeddingModelEntry)
}

function audioModelEntry(id, name) {
  return {
    id,
    name,
    api: { id, url: PATHS.audioSpeech, npm: OPENAI_COMPATIBLE },
    capabilities: {
      reasoning: false,
      toolcall: false,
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
  const isImage = hasCapability(capabilities, CAPABILITIES.image)
  const isVideo = hasCapability(capabilities, CAPABILITIES.video)
  const isSpeech = hasCapability(capabilities, CAPABILITIES.speech)
  if (!isImage && !isVideo && !isSpeech) return null
  const { name, tag } = modelNameOf(row, id)
  const entry = isImage
    ? {
        id,
        name,
        api: { id, url: PATHS.imageGenerations, npm: OPENAI_COMPATIBLE },
        capabilities: {
          reasoning: false,
          toolcall: false,
          input: { text: true },
          output: { image: true, text: false },
        },
        modalities: { output: ["image"] },
      }
    : isVideo
      ? {
          id,
          name,
          api: { id, url: PATHS.videos, npm: OPENAI_COMPATIBLE },
          capabilities: {
            reasoning: false,
            toolcall: false,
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
  const response = await request({ auth, path: PATHS.chatModels, method: "GET", baseURL: SERVER, signal })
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
    body: { model_capabilities: CAPABILITIES.taskCatalog },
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
  const embeddings = embeddingModels()
  try {
    const taskModels = await fetchTaskModels({ auth, signal })
    return modelsById([...chatModels, ...taskModels, ...embeddings])
  } catch (error) {
    if (signal?.aborted) throw error
    const models = modelsById([...chatModels, ...embeddings])
    models[Symbol.for("magpie.fellBack")] = true
    models[Symbol.for("magpie.fellBackWhy")] = "任务模型目录获取失败，仅显示聊天与嵌入模型"
    return models
  }
}

export const _internal = {
  chatModelEntry,
  taskModelEntry,
  audioModelEntry,
  embeddingModelEntry,
  embeddingModels,
  isOpaqueId,
  modelNameOf,
  modelsById,
  reasoningEffortsOf,
  chatModelsPath: PATHS.chatModels,
  taskModelCapabilities: CAPABILITIES.taskCatalog,
  speechCapabilities: CAPABILITIES.speech,
  reasoningEfforts: [...REASONING_EFFORTS],
  conservativeLimit: CONSERVATIVE_LIMIT,
  unnamedTag: UNNAMED_TAG,
  unmeasuredLimitTag: UNMEASURED_LIMIT_TAG,
  creditRateDivisor: CREDIT_RATE_DIVISOR,
  minCreditRate: MIN_CREDIT_RATE,
  measuredOutputTokens: MEASURED_OUTPUT_TOKENS,
  measuredVision: MEASURED_VISION,
}
