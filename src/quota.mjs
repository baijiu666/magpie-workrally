import { trpc } from "./http.mjs"

const WINDOW_NAME = "积分"
const WINDOW_UNIT = "积分"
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

export function normalizeAmount(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null
  if (value === null || value === undefined) return null
  let text = String(value).trim().replace(SEPARATOR_PATTERN, "")
  if (!text) return null
  const multiplier = /k$/i.test(text) ? KILO : /m$/i.test(text) ? MEGA : 1
  text = text.replace(/[km]$/i, "").replace(/^[^\d+-.]+/, "").replace(/[^\d.eE+-]+$/, "")
  if (!NUMBER_PATTERN.test(text)) return null
  const number = Number(text) * multiplier
  return Number.isFinite(number) ? number : null
}

export function creditBalanceOf(response) {
  const balances = Array.isArray(response?.credit_balances) ? response.credit_balances : []
  const credit = balances.find((item) => String(item?.name ?? "").includes(WINDOW_UNIT))
  for (const candidate of [credit?.balance, response?.balance, response?.present_balance]) {
    const number = normalizeAmount(candidate)
    if (number !== null) return number
  }
  return null
}

export function balanceTextOf(response) {
  const balances = Array.isArray(response?.credit_balances) ? response.credit_balances : []
  const credit = balances.find((item) => String(item?.name ?? "").includes(WINDOW_UNIT))
  for (const candidate of [credit?.display, response?.display, response?.balance_text]) {
    if (typeof candidate === "string" && candidate.trim()) return candidate.trim()
  }
  return ""
}

function percentOf(used, limit) {
  if (!(limit > 0)) return 0
  return Math.round((used / limit) * 10000) / 100
}

function balanceWindowOf(balance, balanceText) {
  const window = { name: WINDOW_NAME, balance, unit: WINDOW_UNIT }
  if (balanceText) window.balanceText = balanceText
  return window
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
