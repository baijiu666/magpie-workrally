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

function stubQuota({ total, balance, mode }) {
  const routes = {
    "POST /zenstudio/api/trpc/Billing/GetCorpTotalQuota": () => total,
    "POST /zenstudio/api/trpc/Billing/GetBalance": () => balance,
    "POST /zenstudio/api/trpc/Billing/GetCorpQuotaMode": () => mode,
  }
  globalThis.fetch = async (input, init = {}) => {
    const request = new Request(input, init)
    const key = `${request.method} ${new URL(request.url).pathname}`
    return routes[key]()
  }
  restoreFetch = () => {
    globalThis.fetch = originalFetch
  }
}

afterEach(() => {
  restoreFetch?.()
  restoreFetch = null
})

test("total_quota=-1 时以余额为准：balance=0 给数字 0，不给「不限额」", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1, used_amount: 0, remaining_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "积分余额", balance: 0 }] }),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  assert.deepEqual(windows[0], { name: "积分", balance: 0, unit: "积分", balanceText: "0" })
  assert.notEqual(windows[0].display, "不限额")
})

test("total_quota=-1 时以余额为准：balance=120", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1, used_amount: 0 } }),
    balance: envelope({ balance: 120 }),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: false } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows[0], { name: "积分", balance: 120, unit: "积分", balanceText: "120" })
})

test("余额优先于额度上限：有余额也有总量时给余额窗口", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({ balance: 60 }),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  const window = windows[0]
  assert.equal(window.balance, 60)
  assert.equal(window.balanceText, "60")
  assert.equal("limit" in window, false)
  assert.equal("amount" in window, false)
  assert.equal("used" in window, false)
  assert.equal("span" in window, false)
  assert.equal("display" in window, false)
})

test("余额带千分位 balanceText", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "积分", balance: 12345.6 }] }),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].balance, 12345.6)
  assert.equal(windows[0].balanceText, "12,345.6")
})

test("credit_balances 名称含「积分」的项优先于 balance 字段", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "赠送积分", balance: 7 }], balance: 99, present_balance: 88 }),
    mode: envelope({ info: { quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].balance, 7)
  assert.equal(windows[0].balanceText, "7")
})

test("无余额字段、total_quota=100、used=40 时给总量窗口，不给 span", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  const window = windows[0]
  assert.equal(window.limit, 100)
  assert.equal(window.amount, 40)
  assert.equal(window.used, 40)
  assert.equal(window.unit, "积分")
  assert.equal("span" in window, false)
  assert.equal("display" in window, false)
  assert.equal("balance" in window, false)
})

test("used_amount 缺失时不给 used，用 remaining_quota 推 amount", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, remaining_quota: 70 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  const window = windows[0]
  assert.equal(window.limit, 100)
  assert.equal(window.amount, 30)
  assert.equal("used" in window, false)
  assert.equal("display" in window, false)
  assert.equal("span" in window, false)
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

test("quota_enabled=false 且无余额时不画总量条，给未提供额度数据", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 10 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: false } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows[0], { name: "积分", unit: "积分", display: quotaInternal.missingDisplay })
  assert.equal("limit" in windows[0], false)
  assert.equal("balance" in windows[0], false)
})

test("total_quota 为 -1 且无余额时给未提供额度数据", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1, used_amount: 0, remaining_quota: -1 } }),
    balance: envelope({}),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows[0], { name: "积分", unit: "积分", display: "未提供额度数据" })
})

test("三个接口都无字段时给未提供额度数据", async () => {
  stubQuota({
    total: envelope({}),
    balance: envelope({}),
    mode: envelope({}),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.deepEqual(windows[0], { name: "积分", unit: "积分", display: "未提供额度数据" })
})

test("总量与周期接口失败时仍返回余额窗口", async () => {
  stubQuota({
    total: failure(),
    balance: envelope({ balance: 9 }),
    mode: failure(),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].balance, 9)
  assert.equal(windows[0].balanceText, "9")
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
  assert.equal(windows[0].used, 40)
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
