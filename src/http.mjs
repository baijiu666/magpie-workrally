import { PATHS } from "./config.mjs"
import { SERVER, clientVersion, provider } from "./manifest.mjs"

export const ERROR_TEXT = Object.freeze({
  signInMissing: "所有账号已退出登录，请重新登录",
  signInExpired: "所有账号已退出登录，请重新登录",
  creditsExhausted: `${provider.name} 积分不足`,
  invalidRequest: `${provider.name} 请求参数不正确`,
  upstreamFailed: `${provider.name} 上游返回错误`,
  networkFailed: `${provider.name} 网络连接失败`,
  ipRestricted: `${provider.name} 当前登录 IP 不支持该应用`,
  browserMissing: "没有找到 Chromium 内核浏览器，请先安装 Chrome、Edge 或其它 Chromium 浏览器",
  unsupportedEndpoint: `${provider.name} 插件不支持该接口`,
})

const SIGN_IN_PATTERN = /登录失效|登录已失效|请重新登录|重新登录/u
const QUOTA_PATTERN = /积分不足|余额不足|额度不足|额度已用尽|insufficient_quota|insufficient_balance|quota_exceeded/i
const JSON_BODY_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"])

export class RallyError extends Error {
  constructor(message, { status = 502, code = "", signIn = "", body = "" } = {}) {
    super(message)
    this.name = "RallyError"
    this.status = status
    this.code = code
    this.signIn = signIn
    this.body = body
  }
}

export function sanitizeText(text, max = 400) {
  const cleaned = String(text ?? "")
    .replace(/eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}/g, "[token]")
    .replace(/\s+/g, " ")
    .trim()
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned
}

export function parseObjectOrNull(text) {
  if (typeof text !== "string") return null
  try {
    const value = JSON.parse(text)
    return value && typeof value === "object" ? value : null
  } catch {
    return null
  }
}

export function parseObject(text) {
  return parseObjectOrNull(text) ?? {}
}

function accessCookie(access) {
  const text = String(access ?? "").trim()
  if (!text.startsWith("{")) return text
  try {
    const parsed = JSON.parse(text)
    return String(parsed?.cookie ?? parsed?.key ?? "").trim()
  } catch {
    return ""
  }
}

function normalizeCookie(text) {
  const entries = []
  for (const part of String(text ?? "").split(/[;\r\n]+/)) {
    const pair = part.trim().replace(/^cookie\s*:\s*/i, "")
    const separator = pair.indexOf("=")
    if (separator <= 0) continue
    const name = pair.slice(0, separator).trim()
    const value = pair.slice(separator + 1).trim()
    if (!name) continue
    const existing = entries.findIndex(([key]) => key === name)
    if (existing >= 0) entries.splice(existing, 1)
    entries.push([name, value])
  }
  return entries.map(([name, value]) => `${name}=${value}`).join("; ")
}

export function cookieHeader(auth) {
  const direct = auth?.cookie ?? auth?.key
  if (typeof direct === "string" && direct.trim()) return normalizeCookie(direct)
  const fromAccess = accessCookie(auth?.access)
  return fromAccess ? normalizeCookie(fromAccess) : ""
}

export function baseHeaders(auth) {
  const headers = {
    accept: "application/json",
    Channel: "desktop",
    "X-Client-Version": clientVersion(),
  }
  const cookie = cookieHeader(auth)
  if (cookie) headers.Cookie = cookie
  return headers
}

function mergeHeaders(base, extra) {
  const merged = new Map()
  for (const [key, value] of Object.entries(base ?? {})) {
    if (value === undefined || value === null) continue
    merged.set(key.toLowerCase(), [key, String(value)])
  }
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value === undefined || value === null) continue
    merged.set(key.toLowerCase(), [key, String(value)])
  }
  return Object.fromEntries(merged.values())
}

function withJsonContentType(headers) {
  if (Object.keys(headers).some((key) => key.toLowerCase() === "content-type")) return headers
  return { ...headers, "content-type": "application/json" }
}

function resolveUrl(path, baseURL) {
  const target = String(path ?? "")
  if (/^https?:\/\//i.test(target)) return target
  const base = String(baseURL ?? SERVER).replace(/\/+$/, "")
  return `${base}${target.startsWith("/") ? "" : "/"}${target}`
}

export async function request({ auth, path, method = "POST", body, headers, signal, baseURL } = {}) {
  const verb = String(method ?? "POST").toUpperCase()
  const init = { method: verb, headers: mergeHeaders(baseHeaders(auth), headers), signal }
  if (body !== undefined && body !== null && JSON_BODY_METHODS.has(verb)) {
    init.body = typeof body === "string" ? body : JSON.stringify(body)
    init.headers = withJsonContentType(init.headers)
  }
  try {
    return await fetch(resolveUrl(path, baseURL), init)
  } catch (error) {
    if (error?.name === "AbortError") throw error
    throw new RallyError(`${ERROR_TEXT.networkFailed}：${sanitizeText(error?.message ?? error)}`, {
      status: 502,
      code: "network_error",
    })
  }
}

function failureMessage(payload, fallback) {
  const candidates = [payload?.error?.message, payload?.msg, payload?.message, payload?.error?.msg]
  for (const candidate of candidates) {
    const text = String(candidate ?? "").trim()
    if (text) return text
  }
  return fallback
}

export function failureFromResponse(response, payload) {
  const status = Number(response?.status) || 502
  const message = failureMessage(payload, "")
  const envelopeCode = Number(payload?.error?.code ?? payload?.code)
  const code = String(payload?.error?.code ?? payload?.code ?? payload?.retCode ?? "").trim()
  if (status === 401 || envelopeCode === 401 || SIGN_IN_PATTERN.test(message)) {
    return new RallyError(ERROR_TEXT.signInExpired, { status: 401, code: code || "401", signIn: "expired", body: message })
  }
  if (status === 402 || envelopeCode === 402 || QUOTA_PATTERN.test(message)) {
    return new RallyError(ERROR_TEXT.creditsExhausted, { status: 402, code: code || "402", signIn: "kept", body: message })
  }
  if (status === 403 || envelopeCode === 403) {
    return new RallyError(message || ERROR_TEXT.ipRestricted, { status: 403, code: code || "403", body: message })
  }
  if (status === 404 || envelopeCode === 404) {
    return new RallyError(message || "对象不可用", { status: 404, code: code || "404", body: message })
  }
  if (status === 429 || envelopeCode === 429) {
    return new RallyError(message || ERROR_TEXT.upstreamFailed, { status: 429, code: code || "429", body: message })
  }
  if (status >= 500) return new RallyError(message || ERROR_TEXT.upstreamFailed, { status, code, body: message })
  if (status >= 400) return new RallyError(message || ERROR_TEXT.invalidRequest, { status, code, body: message })
  return new RallyError(message || ERROR_TEXT.upstreamFailed, { status: 502, code, body: message })
}

function declaredBusinessCode(payload) {
  for (const value of [payload?.error?.code, payload?.code, payload?.retCode]) {
    if (value === undefined || value === null || value === "") continue
    if (typeof value === "number" && Number.isFinite(value)) return value
    if (typeof value === "string" && value.trim()) return value.trim()
  }
  return undefined
}

function errorBodyText(payload) {
  const value = payload?.error
  if (!value || typeof value !== "object") return ""
  for (const candidate of [value.message, value.msg, value.type]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim()
  }
  return ""
}

export function businessFailureOf(response, payload) {
  if (!payload || typeof payload !== "object") return null
  const code = declaredBusinessCode(payload)
  if (code !== undefined) return Number(code) === 0 ? null : failureFromResponse(response, payload)
  return errorBodyText(payload) ? failureFromResponse(response, payload) : null
}

export async function trpc({ auth, service, method, body, signal, baseURL } = {}) {
  const response = await request({
    auth,
    baseURL,
    path: `${PATHS.trpcPrefix}/${service}/${method}`,
    body: body ?? {},
    signal,
  })
  const payload = parseObjectOrNull(await response.text())
  if (!response.ok) throw failureFromResponse(response, payload)
  if (!payload) throw new RallyError(ERROR_TEXT.upstreamFailed, { status: 502, code: "invalid_body" })
  if (payload.error && Number(payload.error.code ?? 0) !== 0) throw failureFromResponse(response, payload)
  if (payload.retCode !== undefined && Number(payload.retCode) !== 0) throw failureFromResponse(response, payload)
  return payload.response ?? {}
}

function errorType(status) {
  if (status === 401) return "authentication_error"
  if (status === 400 || status === 403 || status === 404) return "invalid_request_error"
  if (status === 402) return "insufficient_quota"
  if (status === 429) return "rate_limit_error"
  return "upstream_error"
}

function jsonResponse(value, status, headers) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}

export function errorResponse(error) {
  const declared = Number(error?.status)
  const status = Number.isInteger(declared) && declared >= 400 && declared <= 599 ? declared : 502
  const signIn = status === 402 ? "kept" : status === 401 ? "expired" : String(error?.signIn ?? "")
  const headers = signIn ? { "X-Magpie-Sign-In": signIn } : {}
  return jsonResponse(
    { error: { message: sanitizeText(error?.message ?? ERROR_TEXT.upstreamFailed), type: errorType(status), code: String(error?.code ?? "") } },
    status,
    headers,
  )
}
