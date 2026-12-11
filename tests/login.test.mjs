import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { _internal, awaitLogin, importAccounts, importFromLocal, methods } from "../src/login.mjs"
import { clientDirectory, provider } from "../src/manifest.mjs"

const BROWSER_NAME_PATTERN = /chrome|chromium|edge|quark|夸克|360|safari/i

test("登录方式有两项且顺序固定", () => {
  assert.equal(methods.length, 2)
  assert.deepEqual(
    methods.map((method) => method.label),
    ["浏览器登录", "从本机导入"],
  )
})

test("登录 label 不含浏览器名", () => {
  for (const method of methods) {
    assert.equal(BROWSER_NAME_PATTERN.test(method.label), false, `label 含浏览器名：${method.label}`)
  }
})

test("浏览器登录在前且本机导入是 api 方式", () => {
  assert.equal(methods[0].type, "oauth")
  assert.equal(typeof methods[0].authorize, "function")
  assert.equal(methods[1].type, "api")
})

test("本机导入无输入框，keyless 且带 authorize", () => {
  const method = methods[1]
  assert.equal(method.keyless, true)
  assert.equal("placeholder" in method, false, "本机导入不应要求粘贴")
  assert.equal(typeof method.authorize, "function")
  assert.equal(method.labels.en, "Import from this computer")
})

test("本机导入 authorize 返回单个结果对象，不是数组", async () => {
  const fakeAccount = { type: "success", cookie: "koa:sess=a; zaccesstoken=b", accountId: "u:c", uid: "u", corpId: "c", name: "甲" }
  let receivedSignal
  const injected = _internal.createLoginMethods({
    importLocal: async ({ signal } = {}) => {
      receivedSignal = signal
      return fakeAccount
    },
  })
  const controller = new AbortController()
  const result = await injected[1].authorize([], { signal: controller.signal })
  assert.equal(Array.isArray(result), false)
  assert.deepEqual(result, fakeAccount)
  assert.equal(receivedSignal, controller.signal)
})

test("本机导入 authorize 捕获异常返回 failed 对象", async () => {
  const injected = _internal.createLoginMethods({
    importLocal: async () => {
      throw new Error("读取失败")
    },
  })
  const result = await injected[1].authorize([], {})
  assert.equal(Array.isArray(result), false)
  assert.equal(result.type, "failed")
  assert.equal(result.error, "读取失败")
})

test("本机导入用清单 clientDirectory 拼目录，不用显示名", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "magpie-workrally-test-"))
  try {
    const result = await importFromLocal({ platform: "win32", env: { APPDATA: sandbox }, homeDirectory: sandbox })
    assert.equal(Array.isArray(result), false)
    assert.equal(result.type, "failed")
    assert.equal(result.error.includes(join(sandbox, "WorkRally")), true, result.error)
  } finally {
    rmSync(sandbox, { recursive: true, force: true })
  }
})

test("clientDirectory 返回 WorkRally 且与 provider.name 解耦", () => {
  assert.equal(clientDirectory(), "WorkRally")
  assert.equal(provider.clientDirectory, "WorkRally")
  assert.equal(clientDirectory({ name: "改名后的显示名", clientDirectory: "WorkRally" }), "WorkRally")
  assert.equal(clientDirectory({ name: "改名后的显示名" }), "改名后的显示名")
  assert.throws(() => clientDirectory({}), /name/)
})

function withImmediateTimers(run) {
  const originalSetTimeout = globalThis.setTimeout
  globalThis.setTimeout = (callback) => {
    queueMicrotask(callback)
    return 0
  }
  return run().finally(() => {
    globalThis.setTimeout = originalSetTimeout
  })
}

test("awaitLogin 连续 3 次读到 0 个页面判定窗口已关闭", async () => {
  let probes = 0
  const result = await withImmediateTimers(() =>
    awaitLogin({
      port: 1,
      probe: async () => {
        probes += 1
        return { reachable: true, pageCount: 0 }
      },
    }),
  )
  assert.equal(result.account, undefined)
  assert.equal(result.error, "登录窗口已关闭，请重新登录")
  assert.equal(probes, 3)
})

test("awaitLogin 连续 2 次空页面后恢复有页面则不判定关闭", async () => {
  const pageCounts = [0, 0, 1]
  const controller = new AbortController()
  let probes = 0
  const result = await withImmediateTimers(() =>
    awaitLogin({
      port: 1,
      signal: controller.signal,
      probe: async () => {
        const pageCount = pageCounts[probes] ?? 1
        probes += 1
        if (probes === pageCounts.length) controller.abort()
        return { reachable: true, pageCount }
      },
    }),
  )
  assert.equal(probes, 3)
  assert.notEqual(result.error, "登录窗口已关闭，请重新登录")
})

function withStubFetch(handler, run) {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init = {}) => handler(new Request(input, init))
  return run().finally(() => {
    globalThis.fetch = originalFetch
  })
}

test("auth.import 接受 Cookie 串返回数组", async () => {
  const results = await withStubFetch(
    () => new Response(JSON.stringify({ code: 401 }), { status: 401 }),
    () => importAccounts(["koa:sess=a; zaccesstoken=b", "koa:sess=c; zaccesstoken=d"]),
  )
  assert.equal(Array.isArray(results), true)
  assert.equal(results.length, 2)
  assert.equal(results[0].type, "failed")
})

test("auth.import 接受导出账号 JSON 返回数组", async () => {
  const exported = JSON.stringify({ [provider.id]: { "u1:c1": { cookie: "koa:sess=a; zaccesstoken=b" } } })
  const results = await withStubFetch(
    () =>
      new Response(
        JSON.stringify({ code: 0, userInfo: { self: { id: "u1", name: "甲" }, corp: { id: "c1", name: "企业" } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    () => importAccounts([exported]),
  )
  assert.equal(Array.isArray(results), true)
  assert.equal(results.length, 1)
  assert.equal(results[0].type, "success")
  assert.equal(results[0].accountId, "u1:c1")
})
