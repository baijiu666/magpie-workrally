import { trpc } from "./http.mjs"

const WINDOW_NAME = "积分"
const WINDOW_UNIT = "积分"
const PREFIX_WORD = "剩余"
const KILO = 1024
const MEGA = 1024 * 1024
const SEPARATOR_PATTERN = /[\s,\u00a0\u2009，]/g
const NUMBER_PATTERN = /^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/

export const DISPLAY = Object.freeze({
  exhausted: "已用尽",
  unavailable: "无可用额度",
  noLimit: "未设上限",
  missing: "未提供额度数据",
})

function readAmount(value) {
  if (typeof value === "number") {
    return Number.isFinite(value) ? { amount: value, text: String(value) } : null
  }
  if (value === null || value === undefined) return null
  let text = String(value).trim().replace(SEPARATOR_PATTERN, "")
  if (!text) return null
  const multiplier = /k$/i.test(text) ? KILO : /m$/i.test(text) ? MEGA : 1
  text = text.replace(/[km]$/i, "").replace(/^[^\d+-.]+/, "").replace(/[^\d.eE+-]+$/, "")
  if (!NUMBER_PATTERN.test(text)) return null
  const amount = Number(text) * multiplier
  if (!Number.isFinite(amount)) return null
  return { amount, text: multiplier === 1 ? text : String(amount) }
}

export function normalizeAmount(value) {
  const reading = readAmount(value)
  return reading === null ? null : reading.amount
}

function plainDecimalText(text) {
  let plain = text.replace(/^\+/, "")
  plain = plain.replace(/^(-?)0+(?=\d)/, "$1")
  if (plain.startsWith(".")) plain = `0${plain}`
  if (plain.startsWith("-.")) plain = `-0${plain.slice(1)}`
  if (plain.endsWith(".")) plain = plain.slice(0, -1)
  return plain === "" || plain === "-" ? "0" : plain
}

function balanceTextOfReading(reading) {
  return Number.isInteger(reading.amount) ? String(reading.amount) : plainDecimalText(reading.text)
}

function creditItemOf(response) {
  const balances = Array.isArray(response?.credit_balances) ? response.credit_balances : []
  return balances.find((item) => String(item?.name ?? "").includes(WINDOW_UNIT))
}

function balanceReadingOf(response) {
  const credit = creditItemOf(response)
  for (const candidate of [credit?.balance, response?.balance, response?.present_balance]) {
    const reading = readAmount(candidate)
    if (reading !== null) return reading
  }
  return null
}

function stripUnitWords(text) {
  return text.replaceAll(PREFIX_WORD, "").replaceAll(WINDOW_UNIT, "").trim()
}

export function creditBalanceOf(response) {
  const reading = balanceReadingOf(response)
  return reading === null ? null : reading.amount
}

export function balanceTextOf(response) {
  const credit = creditItemOf(response)
  for (const candidate of [credit?.display, response?.display, response?.balance_text]) {
    if (typeof candidate !== "string") continue
    const text = stripUnitWords(candidate)
    if (text) return text
  }
  const reading = balanceReadingOf(response)
  return reading === null ? "" : balanceTextOfReading(reading)
}

function percentOf(used, limit) {
  if (!(limit > 0)) return 0
  return Math.round((used / limit) * 10000) / 100
}

function balanceWindowOf(balance, balanceText) {
  return { name: WINDOW_NAME, balance, balanceText: balanceText || String(balance), unit: WINDOW_UNIT }
}

function textWindowOf(display) {
  return { name: WINDOW_NAME, unit: WINDOW_UNIT, display }
}

function barWindowOf(limit, amount) {
  return {
    name: WINDOW_NAME,
    amount,
    limit,
    used: Math.max(0, percentOf(amount, limit)),
    unit: WINDOW_UNIT,
  }
}

export function quotaWindowsOf({ balance, balanceText = "", quotaInfo, quotaEnabled }) {
  if (balance !== null) return [balanceWindowOf(balance, balanceText)]
  const limit = normalizeAmount(quotaInfo?.total_quota)
  const usedAmount = normalizeAmount(quotaInfo?.used_amount)
  const remainingQuota = normalizeAmount(quotaInfo?.remaining_quota)
  const derivedAmount =
    limit !== null && remainingQuota !== null && limit > 0 ? Math.max(0, limit - remainingQuota) : null
  const amount = usedAmount ?? derivedAmount
  const activeLimit = quotaEnabled === false ? null : limit
  if (activeLimit === null) {
    if (amount === null) return [textWindowOf(DISPLAY.missing)]
    return []
  }
  if (activeLimit > 0) {
    if (amount === null) return []
    return [barWindowOf(activeLimit, amount)]
  }
  if (activeLimit === 0) {
    return [textWindowOf(amount !== null && amount > 0 ? DISPLAY.exhausted : DISPLAY.unavailable)]
  }
  return [textWindowOf(DISPLAY.noLimit)]
}

export async function usage({ auth, signal } = {}) {
  const [totalResult, balanceResult, modeResult] = await Promise.allSettled([
    trpc({ auth, service: "Billing", method: "GetCorpTotalQuota", signal }),
    trpc({ auth, service: "Billing", method: "GetBalance", signal }),
    trpc({ auth, service: "Billing", method: "GetCorpQuotaMode", signal }),
  ])
  if (totalResult.status === "rejected" && balanceResult.status === "rejected" && modeResult.status === "rejected") {
    throw totalResult.reason
  }

  const quotaInfo = totalResult.status === "fulfilled" ? totalResult.value?.info ?? {} : {}
  const modeInfo = modeResult.status === "fulfilled" ? modeResult.value?.info ?? {} : {}
  const balancePayload = balanceResult.status === "fulfilled" ? balanceResult.value : null
  return {
    windows: quotaWindowsOf({
      balance: creditBalanceOf(balancePayload),
      balanceText: balanceTextOf(balancePayload),
      quotaInfo,
      quotaEnabled: modeInfo?.quota_enabled,
    }),
  }
}

export const _internal = {
  creditBalanceOf,
  balanceTextOf,
  balanceWindowOf,
  barWindowOf,
  textWindowOf,
  quotaWindowsOf,
  normalizeAmount,
  missingDisplay: DISPLAY.missing,
  windowName: WINDOW_NAME,
  windowUnit: WINDOW_UNIT,
}
