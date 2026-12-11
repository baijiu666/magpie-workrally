import test, { afterEach } from "node:test"
import assert from "node:assert/strict"

import { usage } from "../src/quota.mjs"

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

test("有总量时给 limit、amount、used 和月度 span", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({ balance: 60 }),
    mode: envelope({ info: { reset_cycle: 3 } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  const window = windows[0]
  assert.equal(window.limit, 100)
  assert.equal(window.amount, 40)
  assert.equal(window.used, 40)
  assert.equal(window.span, 2592000)
  assert.equal(window.unit, "积分")
})

test("total_quota 为 -1 时只给 balance 与 balanceText", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: -1, used_amount: 0, remaining_quota: -1 } }),
    balance: envelope({ credit_balances: [{ name: "积分余额", balance: 5 }] }),
    mode: envelope({ info: { reset_cycle: 3 } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  const window = windows[0]
  assert.equal(window.balance, 5)
  assert.equal(window.balanceText, "5")
  assert.equal("limit" in window, false)
  assert.equal("used" in window, false)
  assert.equal("span" in window, false)
})

test("used_amount 缺失时不给 used，用 remaining_quota 推 amount", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, remaining_quota: 70 } }),
    balance: envelope({ balance: 70 }),
    mode: envelope({ info: { reset_cycle: 3 } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows.length, 1)
  const window = windows[0]
  assert.equal(window.limit, 100)
  assert.equal(window.amount, 30)
  assert.equal("used" in window, false)
  assert.equal(window.display, "剩余 70 / 100 积分")
  assert.equal(window.span, 2592000)
})

test("reset_cycle 3 对应 30 天 span", async () => {
  stubQuota({
    total: envelope({ info: { total_quota: 100, used_amount: 40 } }),
    balance: envelope({ balance: 60 }),
    mode: envelope({ info: { reset_cycle: 3 } }),
  })
  const { windows } = await usage({ auth: AUTH })
  assert.equal(windows[0].span, 2592000)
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
