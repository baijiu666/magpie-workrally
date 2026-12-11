import { trpc } from "./http.mjs"

const CREDIT_WINDOW_NAME = "积分"
const CREDIT_UNIT = "积分"
const MISSING_DISPLAY = "未提供额度数据"

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function creditBalanceOf(response) {
  const balances = Array.isArray(response?.credit_balances) ? response.credit_balances : []
  const credit = balances.find((item) => String(item?.name ?? "").includes(CREDIT_UNIT))
  for (const candidate of [credit?.balance, response?.balance, response?.present_balance]) {
    const number = toNumber(candidate)
    if (number !== null) return number
  }
  return null
}

function percentOf(used, limit) {
  if (!(limit > 0)) return 0
  return Math.round((used / limit) * 10000) / 100
}

function balanceWindowOf(balance) {
  return {
    name: CREDIT_WINDOW_NAME,
    balance,
    unit: CREDIT_UNIT,
    balanceText: balance.toLocaleString("en-US"),
  }
}

function countedWindowOf(quotaInfo) {
  const totalQuota = toNumber(quotaInfo?.total_quota)
  const usedAmount = toNumber(quotaInfo?.used_amount)
  const remainingQuota = toNumber(quotaInfo?.remaining_quota)
  const window = { name: CREDIT_WINDOW_NAME, limit: totalQuota, unit: CREDIT_UNIT }
  const amount = usedAmount ?? (remainingQuota !== null && remainingQuota >= 0 ? totalQuota - remainingQuota : null)
  if (amount !== null) window.amount = amount
  if (usedAmount !== null) window.used = percentOf(usedAmount, totalQuota)
  return window
}

function quotaWindowOf(quotaInfo, modeInfo, balance) {
  if (balance !== null) return balanceWindowOf(balance)
  const totalQuota = toNumber(quotaInfo?.total_quota)
  if (totalQuota > 0 && modeInfo?.quota_enabled !== false) return countedWindowOf(quotaInfo)
  return { name: CREDIT_WINDOW_NAME, unit: CREDIT_UNIT, display: MISSING_DISPLAY }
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
  const balance = balanceResult.status === "fulfilled" ? creditBalanceOf(balanceResult.value) : null

  return { windows: [quotaWindowOf(quotaInfo, modeInfo, balance)] }
}

export const _internal = {
  creditBalanceOf,
  balanceWindowOf,
  countedWindowOf,
  quotaWindowOf,
  missingDisplay: MISSING_DISPLAY,
  windowName: CREDIT_WINDOW_NAME,
  windowUnit: CREDIT_UNIT,
}
