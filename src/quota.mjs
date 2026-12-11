import { trpc } from "./http.mjs"

const CREDIT_WINDOW_NAME = "积分"
const CREDIT_UNIT = "积分"
const CYCLE_SECONDS = Object.freeze({ 1: 86400, 2: 604800, 3: 2592000 })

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

  const totalQuota = toNumber(quotaInfo.total_quota)
  const usedAmount = toNumber(quotaInfo.used_amount)
  const remainingQuota = toNumber(quotaInfo.remaining_quota)
  const span = CYCLE_SECONDS[toNumber(modeInfo.reset_cycle)]

  let window
  if (totalQuota > 0) {
    const amount = usedAmount ?? (remainingQuota !== null && remainingQuota >= 0 ? totalQuota - remainingQuota : null)
    const remaining = remainingQuota !== null && remainingQuota >= 0 ? remainingQuota : amount !== null ? totalQuota - amount : null
    window = {
      name: CREDIT_WINDOW_NAME,
      limit: totalQuota,
      unit: CREDIT_UNIT,
    }
    if (amount !== null) window.amount = amount
    if (usedAmount !== null) window.used = percentOf(usedAmount, totalQuota)
    if (remaining !== null) window.display = `剩余 ${remaining} / ${totalQuota} ${CREDIT_UNIT}`
    if (span) window.span = span
  } else if (balance !== null) {
    window = {
      name: CREDIT_WINDOW_NAME,
      balance,
      unit: CREDIT_UNIT,
      balanceText: balance.toLocaleString("en-US"),
    }
  }

  return { windows: window ? [window] : [] }
}
