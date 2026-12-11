import { trpc } from "./http.mjs"

const CREDIT_WINDOW_NAME = "积分"
const CREDIT_UNIT = "积分"
const UNLIMITED_DISPLAY = "不限额"

function toNumber(value) {
  if (value === null || value === undefined || value === "") return null
  const number = Number(value)
  return Number.isFinite(number) ? number : null
}

function creditBalanceOf(response) {
  const balances = Array.isArray(response?.credit_balances) ? response.credit_balances : []
  const credit = balances.find((item) => String(item?.name ?? "").includes(CREDIT_UNIT))
  const picked = credit?.balance ?? response?.balance ?? response?.present_balance
  return toNumber(picked)
}

function percentOf(used, limit) {
  if (!(limit > 0)) return 0
  return Math.round((used / limit) * 10000) / 100
}

function unlimitedOf(quotaInfo, modeInfo) {
  const totalQuota = toNumber(quotaInfo?.total_quota)
  if (totalQuota !== null && totalQuota < 0) return true
  return modeInfo?.quota_enabled === false
}

function countedWindowOf(quotaInfo, balance) {
  const totalQuota = toNumber(quotaInfo?.total_quota)
  const usedAmount = toNumber(quotaInfo?.used_amount)
  const remainingQuota = toNumber(quotaInfo?.remaining_quota)
  if (totalQuota > 0) {
    const window = { name: CREDIT_WINDOW_NAME, limit: totalQuota, unit: CREDIT_UNIT }
    const amount = usedAmount ?? (remainingQuota !== null && remainingQuota >= 0 ? totalQuota - remainingQuota : null)
    if (amount !== null) window.amount = amount
    if (usedAmount !== null) window.used = percentOf(usedAmount, totalQuota)
    return window
  }
  if (balance !== null) {
    return {
      name: CREDIT_WINDOW_NAME,
      balance,
      unit: CREDIT_UNIT,
      balanceText: balance.toLocaleString("en-US"),
    }
  }
  return null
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

  const window = unlimitedOf(quotaInfo, modeInfo)
    ? { name: CREDIT_WINDOW_NAME, unit: CREDIT_UNIT, display: UNLIMITED_DISPLAY }
    : countedWindowOf(quotaInfo, balance)

  return { windows: window ? [window] : [] }
}

export const _internal = {
  unlimitedOf,
  countedWindowOf,
  unlimitedDisplay: UNLIMITED_DISPLAY,
  windowName: CREDIT_WINDOW_NAME,
  windowUnit: CREDIT_UNIT,
}
