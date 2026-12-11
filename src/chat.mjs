import { randomBytes } from "node:crypto"
import { SERVER } from "./manifest.mjs"
import { baseHeaders, errorResponse, failureFromResponse, parseObject, request } from "./http.mjs"

const CHAT_COMPLETION_PATH = "/api/llmproxy/chat/completions"
export const EFFORT_HEADER = "x-magpie-effort"
const EFFORT_PATTERN = /^[a-z]{3,16}$/

function randomHex(byteLength) {
  return randomBytes(byteLength).toString("hex")
}

function threadIdOf(body) {
  const raw = body?.session_id ?? body?.run_id
  const value = typeof raw === "string" ? raw.split("-failover-")[0].trim() : ""
  return value || randomHex(16)
}

function withUsageOption(body) {
  if (!body || typeof body !== "object" || body.stream !== true) return body
  const options = body.stream_options && typeof body.stream_options === "object" ? body.stream_options : {}
  return { ...body, stream_options: { ...options, include_usage: true } }
}

function withReasoningEffort(body, effort) {
  if (!body || typeof body !== "object" || body.reasoning_effort) return body
  const value = typeof effort === "string" ? effort.trim().toLowerCase() : ""
  if (!EFFORT_PATTERN.test(value)) return body
  return { ...body, reasoning_effort: value }
}

function chatHeaders(auth, threadId) {
  return {
    ...baseHeaders(auth),
    "Content-Type": "application/json",
    Authorization: "Bearer rally-proxy",
    "Venus-Session-Id": threadId,
    traceparent: `00-${randomHex(16)}-${randomHex(8)}-01`,
  }
}

function isBusinessFailure(payload) {
  if (!payload || typeof payload !== "object") return false
  const envelope = payload.error
  if (envelope && typeof envelope === "object") {
    const envelopeCode = Number(envelope.code)
    if (Number.isFinite(envelopeCode) && envelopeCode !== 0) return true
    if (String(envelope.message ?? "").trim()) return true
  }
  const code = payload.code
  return code !== undefined && code !== null && String(code).trim() !== "" && String(code) !== "0"
}

function passthroughResponse(response) {
  const headers = new Headers(response.headers)
  headers.delete("content-length")
  headers.delete("content-encoding")
  headers.delete("transfer-encoding")
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

export async function chat({ auth, body, effort, signal }) {
  const threadId = threadIdOf(body)
  let upstream
  try {
    upstream = await request({
      auth,
      path: CHAT_COMPLETION_PATH,
      method: "POST",
      body: withUsageOption(withReasoningEffort(body, effort)),
      headers: chatHeaders(auth, threadId),
      baseURL: SERVER,
      signal,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    return errorResponse(error)
  }
  if (!upstream.ok) {
    const payload = parseObject(await upstream.text().catch(() => ""))
    return errorResponse(failureFromResponse(upstream, payload))
  }
  const contentType = upstream.headers.get("content-type") || ""
  if (!contentType.includes("text/event-stream")) {
    const payload = parseObject(await upstream.clone().text().catch(() => ""))
    if (isBusinessFailure(payload)) return errorResponse(failureFromResponse(upstream, payload))
  }
  return passthroughResponse(upstream)
}

export const _internal = {
  upstreamUrl: `${SERVER}${CHAT_COMPLETION_PATH}`,
  upstreamPath: CHAT_COMPLETION_PATH,
  effortHeader: EFFORT_HEADER,
  threadIdOf,
  withUsageOption,
  withReasoningEffort,
  chatHeaders,
  isBusinessFailure,
  passthroughResponse,
}
