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

test("有总量时给 limit、amount、used，不给 span 与 display", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({ balance: 60 }),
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

test("total_quota 为 -1 时给文字窗口「不限额」，不给 balance", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1, used_amount: 0, remaining_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "积分余额", balance: 0 }] }),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  assert.deepEqual(windows[0], { name: "积分", unit: "积分", display: "不限额" })
})

test("quota_enabled 为 false 时给文字窗口「不限额」，即使有余额", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 10 } }),
    balance: envelope({ balance: 90 }),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: false } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  assert.equal(windows[0].display, quotaInternal.unlimitedDisplay)
  assert.equal("balance" in windows[0], false)
  assert.equal("limit" in windows[0], false)
  assert.equal("used" in windows[0], false)
  assert.equal("span" in windows[0], false)
})

test("used_amount 缺失时不给 used，用 remaining_quota 推 amount，不写 display", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, remaining_quota: 70 } }),
    balance: envelope({ balance: 70 }),
    mode: envelope({ info: { reset_cycle: 3, quota_enabled: true } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  const window = windows[0]
  assert.equal(window.limit, 100)
  assert.equal(window.amount, 30)
  assert.equal("used" in window, false)
  assert.equal("display" in window, false)
  assert.equal("span" in window, false)
})

test("任何 reset_cycle 都不再产出 span", async () => {
  for (const resetCycle of [1, 2, 3, 4]) {
    stubQuota({
      total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
      balance: envelope({ balance: 60 }),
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
  assert.equal(windows.length, 1)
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
  assert.equal(windows.length, 1)
  assert.equal(windows[0].limit, 100)
  assert.equal(windows[0].used, 40)
  assert.equal("span" in windows[0], false)
})
