import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { awaitLogin, importFromLocal, methods } from "../src/login.mjs"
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

test("本机导入用清单 clientDirectory 拼目录，不用显示名", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "magpie-workrally-test-"))
  try {
    const results = await importFromLocal({ platform: "win32", env: { APPDATA: sandbox }, homeDirectory: sandbox })
    assert.equal(results.length, 1)
    assert.equal(results[0].type, "failed")
    assert.equal(results[0].error.includes(join(sandbox, "WorkRally")), true, results[0].error)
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
