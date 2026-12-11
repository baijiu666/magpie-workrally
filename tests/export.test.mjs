import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"

import { exportAccounts } from "../src/export-accounts.mjs"
import { providerId } from "../src/manifest.mjs"

function withStore(store, run) {
  const sandbox = mkdtempSync(join(tmpdir(), "magpie-workrally-export-"))
  try {
    const pluginAuthPath = join(sandbox, "plugin-auth.json")
    writeFileSync(pluginAuthPath, JSON.stringify(store))
    return run({ sandbox, pluginAuthPath }).finally(() => rmSync(sandbox, { recursive: true, force: true }))
  } catch (error) {
    rmSync(sandbox, { recursive: true, force: true })
    throw error
  }
}

function exportedFile(sandbox, provider) {
  const name = readdirSync(sandbox).find((entry) => entry.startsWith(`magpie-${provider}-accounts-`) && entry.endsWith(".json"))
  return name ? join(sandbox, name) : ""
}

test("同名昵称的多个账号按 uid 分键导出，不丢账号", async () => {
  const provider = providerId()
  const store = {
    [provider]: { accountId: "baijiu", uid: "u1:c1", type: "oauth", refresh: "r1" },
    [`${provider}#second`]: { accountId: "baijiu", uid: "u2:c2", type: "oauth", refresh: "r2" },
  }
  await withStore(store, async ({ sandbox, pluginAuthPath }) => {
    const result = await exportAccounts({ pluginAuthPath, downloadDirectory: sandbox, now: 0 })
    assert.match(result.message, /已导出 2 个账号/)
    const file = exportedFile(sandbox, provider)
    assert.notEqual(file, "")
    const exported = JSON.parse(readFileSync(file, "utf8"))
    assert.deepEqual(Object.keys(exported[provider]).sort(), ["u1:c1", "u2:c2"])
    assert.equal(exported[provider]["u1:c1"].refresh, "r1")
    assert.equal(exported[provider]["u2:c2"].refresh, "r2")
  })
})

test("旧账号没有 uid 时退回 accountId 分键，仍可导出", async () => {
  const provider = providerId()
  const store = { [provider]: { accountId: "旧账号", type: "oauth", refresh: "r0" } }
  await withStore(store, async ({ sandbox, pluginAuthPath }) => {
    const result = await exportAccounts({ pluginAuthPath, downloadDirectory: sandbox, now: 0 })
    assert.match(result.message, /已导出 1 个账号/)
    const exported = JSON.parse(readFileSync(exportedFile(sandbox, provider), "utf8"))
    assert.equal(exported[provider]["旧账号"].refresh, "r0")
  })
})
