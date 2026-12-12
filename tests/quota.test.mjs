import test, { afterEach } from "node:test"
import assert from "node:assert/strict"

import { usage, _internal as quotaInternal } from "../src/quota.mjs"

const originalFetch = globalThis.fetch
let restoreFetch = null

const AUTH = { cookie: "koa:sess=a; zaccesstoken=b" }

function envelope(response) {
  return new Response(JSON.stringify({ retCode: 0, error: { code: 0, message: "" }, response }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

function failure() {
  return new Response("", { status: 500 })
}

function stubQuota({ total, balance, mode, pricing, calls = {} }) {
  const routes = {
    "POST /zenstudio/api/trpc/Billing/GetCorpTotalQuota": () => total,
    "POST /zenstudio/api/trpc/Billing/GetBalance": () => balance,
    "POST /zenstudio/api/trpc/Billing/GetCorpQuotaMode": () => mode,
    "POST /zenstudio/api/trpc/Billing/Pricing": () => pricing,
  }
  globalThis.fetch = async (input, init = {}) => {
    const request = new Request(input, init)
    const key = `${request.method} ${new URL(request.url).pathname}`
    calls[key] = (calls[key] ?? 0) + 1
    const value = routes[key]()
    return value instanceof Response ? value.clone() : value
  }
  restoreFetch = () => {
    globalThis.fetch = originalFetch
  }
}

function pricingEnvelope(quotas) {
  return envelope({ overall_ok: true, results: [{ ok: true, activity_quotas: quotas }] })
}

const DAY_QUOTA = Object.freeze({
  activity_id: "0dezm3q79n6qfzrp52lyk61",
  mode: "credit",
  cycle: "day",
  amount: "100",
  used: "2",
  remaining: "98",
})

afterEach(() => {
  restoreFetch?.()
  restoreFetch = null
  quotaInternal.resetFreeQuotaCache()
})

test("8.0 归一：剥货币符号与千分位，K/M 按 1024 进制", () => {
  assert.equal(quotaInternal.normalizeAmount("$12.40"), 12.4)
  assert.equal(quotaInternal.normalizeAmount("¥1,234.5"), 1234.5)
  assert.equal(quotaInternal.normalizeAmount(" 12 345 "), 12345)
  assert.equal(quotaInternal.normalizeAmount("1.2k"), 1.2 * 1024)
  assert.equal(quotaInternal.normalizeAmount("2M"), 2 * 1024 * 1024)
  assert.equal(quotaInternal.normalizeAmount("-1"), -1)
  assert.equal(quotaInternal.normalizeAmount("abc"), null)
  assert.equal(quotaInternal.normalizeAmount(""), null)
  assert.equal(quotaInternal.normalizeAmount(null), null)
  assert.equal(quotaInternal.normalizeAmount(Number.NaN), null)
  assert.equal(quotaInternal.normalizeAmount(0), 0)
})

test("8.2 第 1 行：有余额给余额窗口，balanceText 为纯数字文本", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({ credit_balances: [{ name: "积分余额", balance: 0 }] }),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", balance: 0, balanceText: "0", unit: "积分" }])
  assert.equal("limit" in windows[0], false)
  assert.equal("display" in windows[0], false)
})

test("8.2 第 1 行：余额取渠道显示文本时去掉「剩余」「积分」字样", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "积分", balance: 12345.6, display: "剩余 12,345.6 积分" }] }),
    mode: envelope({ info: { quota_enabled: false } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", balance: 12345.6, balanceText: "12,345.6", unit: "积分" }])
})

test("余额字符串按 8.0 归一，balanceText 保留原文小数精度", async () => {
  stubQuota({
    total: envelope({}),
    balance: envelope({ balance: "$12.40" }),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].balance, 12.4)
  assert.equal(windows[0].balanceText, "12.40")
})

test("余额窗口恒带 balanceText：整数不带小数，小数保留渠道精度", () => {
  for (const [balance, expected] of [
    [0, "0"],
    [11852, "11852"],
    [0.5, "0.5"],
    [12345.6, "12345.6"],
  ]) {
    const window = quotaInternal.balanceWindowOf(balance, "")
    assert.equal(window.balanceText, expected, `余额 ${balance} 的 balanceText 不是 ${expected}`)
    assert.equal(/剩余|积分/.test(window.balanceText), false, "balanceText 复述了 name 或宿主前缀")
  }
})

test("balanceText 不含「剩余」与「积分」字样", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "积分", balance: 0, display: "剩余 0 积分" }] }),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal("balanceText" in windows[0], true)
  assert.equal(windows[0].balanceText, "0")
})

test("credit_balances 名称含「积分」的项优先于 balance 字段", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "赠送积分", balance: 7 }], balance: 99, present_balance: 88 }),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].balance, 7)
})

test("8.2 第 2 行：无余额、limit>0、有已用 → 画条并给 amount/limit/used", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", amount: 40, limit: 100, used: 40, unit: "积分" }])
})

test("8.2 第 2 行：used 缺失时用 remaining_quota 反推 amount 与 used", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, remaining_quota: 70 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", amount: 30, limit: 100, used: 30, unit: "积分" }])
})

test("8.2 第 2 行：只有 limit 没有已用时不画条", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100 } }),
    balance: envelope({}),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [])
})

test("8.2 第 2 行：剩余大于总量时 amount 取 0，不出负值", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, remaining_quota: 150 } }),
    balance: envelope({}),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", amount: 0, limit: 100, used: 0, unit: "积分" }])
})

test("8.2 第 2 行：已用与剩余同时存在时以已用为准", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 55, remaining_quota: 30 } }),
    balance: envelope({}),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", amount: 55, limit: 100, used: 55, unit: "积分" }])
})

test("8.2 第 3 行：limit=0 且 amount>0 给「已用尽」", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 0, used_amount: 40 } }),
    balance: envelope({}),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", unit: "积分", display: "已用尽" }])
})

test("8.2 第 4 行：limit=0 且 amount 为 0 或缺失给「无可用额度」", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 0 } }),
    balance: envelope({}),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", unit: "积分", display: "无可用额度" }])
})

test("8.2 第 5 行：limit<0 给「未设上限」，不是不限额", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1, used_amount: 0, remaining_quota: -1 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", unit: "积分", display: "未设上限" }])
})

test("8.2 第 6 行：amount/limit/balance/used 全缺失给「未提供额度数据」", async () => {
  stubQuota({
    total: envelope({}),
    balance: envelope({}),
    mode: envelope({}),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", unit: "积分", display: "未提供额度数据" }])
})

test("8.2 第 7 行：无 limit 无 balance，只有 used/amount 时不出窗口", async () => {
  stubQuota({
    total: envelope({ info: { used_amount: 10 } }),
    balance: envelope({}),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [])
})

test("quota_enabled=false 时 limit 按缺失处理：只有 used 时不出窗口", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 10 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: false } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [])
})

test("任何 reset_cycle 都不输出 span", async () => {
  for (const resetCycle of [1, 2, 3, 4]) {
    stubQuota({
      total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
      balance: envelope({}),
      mode: envelope({ info: { reset_cycle: resetCycle, quota_enabled: true } }),
    })
    const { windows } = await usage({ auth: AUTH })
    assert.equal("span" in windows[0], false, `reset_cycle ${resetCycle} 仍输出 span`)
    restoreFetch?.()
    restoreFetch = null
  }
})

test("总量与周期接口失败时仍返回余额窗口", async () => {
  stubQuota({
    total: failure(),
    balance: envelope({ balance: 9 }),
    mode: failure(),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].balance, 9)
  assert.equal("limit" in windows[0], false)
})

test("余额与周期接口失败时仍返回总量窗口", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: failure(),
    mode: failure(),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].limit, 100)
  assert.equal(windows[0].amount, 40)
  assert.equal("span" in windows[0], false)
})

test("三个接口全失败时抛错", async () => {
  stubQuota({
    total: failure(),
    balance: failure(),
    mode: failure(),
  })
  await assert.rejects(() => usage({ auth: AUTH }))
})

test("今日免费额度：day 项生成画条窗口，amount=used、limit=amount、used=百分比、单窗口不设 pool 不带 display", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ balance: 0 }),
    mode: envelope({ info: { quota_enabled: false } }),
    pricing: pricingEnvelope([DAY_QUOTA]),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [
    { name: "今日免费额度", amount: 2, limit: 100, used: 2, unit: "积分", free: true },
  ])
  assert.equal("pool" in windows[0], false)
  assert.equal("display" in windows[0], false)
  assert.equal(windows[0].name.includes("day-free"), false)
})

test("今日免费额度：超支时 used 可大于 100，不截断", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ balance: 0 }),
    mode: envelope({ info: { quota_enabled: false } }),
    pricing: pricingEnvelope([{ ...DAY_QUOTA, amount: "100", used: "130" }]),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].amount, 130)
  assert.equal(windows[0].limit, 100)
  assert.equal(windows[0].used, 130)
})

test("今日免费额度：amount<=0 或 used 缺失时不出该窗口", () => {
  for (const quotas of [
    [{ ...DAY_QUOTA, amount: "0" }],
    [{ ...DAY_QUOTA, amount: "-1" }],
    [{ ...DAY_QUOTA, amount: "" }],
    [{ ...DAY_QUOTA, used: "" }],
    [{ activity_id: "x", mode: "credit", cycle: "day", used: "2", remaining: "98" }],
    [{ ...DAY_QUOTA, cycle: "month" }],
    [],
  ]) {
    assert.equal(quotaInternal.freeQuotaWindowOf(quotas), null, `不应出窗口：${JSON.stringify(quotas)}`)
  }
})

test("今日免费额度：amount<=0 或缺失时走原有余额/总量判定", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({}),
    mode: envelope({ info: { quota_enabled: true } }),
    pricing: pricingEnvelope([{ ...DAY_QUOTA, amount: "0" }]),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", amount: 40, limit: 100, used: 40, unit: "积分" }])
})

test("今日免费额度：余额 0 时只出免费额度一个窗口", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "AI积分", balance: "0" }] }),
    mode: envelope({ info: { quota_enabled: false } }),
    pricing: pricingEnvelope([DAY_QUOTA]),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  assert.equal(windows[0].name, "今日免费额度")
  assert.equal("pool" in windows[0], false)
  assert.equal(windows[0].name.includes("day-free"), false)
})

test("今日免费额度：余额 120 时额外出余额窗口，两个窗口 pool 为中文且不同", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "AI积分", balance: "120" }] }),
    mode: envelope({ info: { quota_enabled: false } }),
    pricing: pricingEnvelope([DAY_QUOTA]),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 2)
  assert.deepEqual(windows[0], {
    name: "今日免费额度",
    amount: 2,
    limit: 100,
    used: 2,
    unit: "积分",
    pool: "免费额度",
    free: true,
  })
  assert.deepEqual(windows[1], { name: "积分", balance: 120, balanceText: "120", unit: "积分", pool: "余额" })
  assert.notEqual(windows[0].pool, windows[1].pool)
  assert.equal("free" in windows[1], false)
  assert.equal(windows.some((window) => window.name.includes("day-free")), false)
})

test("今日免费额度：Pricing 失败时其余额度照常返回", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "AI积分", balance: "0" }] }),
    mode: envelope({ info: { quota_enabled: false } }),
    pricing: failure(),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows, [{ name: "积分", balance: 0, balanceText: "0", unit: "积分" }])
})

test("今日免费额度：60 秒内复用缓存，不重复请求 Pricing", async () => {
  const calls = {}
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ balance: 0 }),
    mode: envelope({ info: { quota_enabled: false } }),
    pricing: pricingEnvelope([DAY_QUOTA]),
    calls,
  })
  await usage({ auth: AUTH })
  await usage({ auth: AUTH })
  assert.equal(calls["POST /zenstudio/api/trpc/Billing/Pricing"], 1)
})
