import { execFileSync } from "node:child_process"
import { createDecipheriv, createHash, pbkdf2Sync } from "node:crypto"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { homedir, tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { findChromiumBrowser, launchChromiumLoginWindow, openDevToolsConnection, waitForCondition } from "./browser-runtime.mjs"
import { ERROR_TEXT, RallyError, cookieHeader, parseObjectOrNull, request, sanitizeText } from "./http.mjs"
import { SERVER, clientDirectory, cookieHost, provider, providerId } from "./manifest.mjs"

export const LOGIN_URL = `${SERVER}/ps-login?source=client`

const COOKIE_NAMES = Object.freeze(["koa:sess", "koa:sess.sig", "zaccesstoken", "zaccesstoken.sig", "zuid", "zuid.sig", "zdeviceid", "zdeviceid.sig"])
const COOKIE_HOST = cookieHost()
const LOGIN_PROFILE_PREFIX = "magpie-workrally-"
const POLL_INTERVAL_MS = 1000
const LOGIN_TIMEOUT_MS = 300_000
const LOCAL_PROBE_TIMEOUT_MS = 1000
const CDP_TIMEOUT_MS = 3000
const CLOSED_SIGNAL_STREAK_LIMIT = 3
const BROWSER_CLOSED_TEXT = "登录窗口已关闭，请重新登录"
const COOKIE_CIPHER_IV = Buffer.alloc(16, 0x20)
const SAFE_STORAGE_SALT = "saltysalt"
const SAFE_STORAGE_ITERATIONS = 1003
const SAFE_STORAGE_KEY_LENGTH = 16

const BROWSER_LOGIN_METHOD = Object.freeze({
  type: "oauth",
  label: "浏览器登录",
  labels: { en: "Sign in with browser", zh: "浏览器登录" },
  async authorize(_inputs, { signal } = {}) {
    const controller = new AbortController()
    forwardSignal(signal, controller)
    const pending = browserLogin({ signal: controller.signal })
    return {
      url: LOGIN_URL,
      method: "auto",
      opened: true,
      callback(_code, options) {
        forwardSignal(options?.signal ?? options, controller)
        return pending
      },
    }
  },
})

export function createLoginMethods({ importLocal = importFromLocal } = {}) {
  return Object.freeze([
    BROWSER_LOGIN_METHOD,
    {
      type: "api",
      keyless: true,
      label: "从本机导入",
      labels: { en: "Import from this computer" },
      async authorize(_inputs, opts = {}) {
        try {
          return await importLocal({ signal: opts?.signal })
        } catch (error) {
          return { type: "failed", error: String(error?.message ?? error) }
        }
      },
    },
  ])
}

export const methods = createLoginMethods()

function forwardSignal(source, controller) {
  if (typeof source?.addEventListener === "function") {
    if (source.aborted) {
      controller.abort()
      return
    }
    source.addEventListener("abort", () => controller.abort(), { once: true })
    return
  }
  if (source?.aborted === true) controller.abort()
}

async function probeWindow(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(LOCAL_PROBE_TIMEOUT_MS) })
    if (!response.ok) return { reachable: true, pageCount: null }
    const targets = await response.json()
    if (!Array.isArray(targets)) return { reachable: true, pageCount: null }
    return { reachable: true, pageCount: targets.filter((target) => target?.type === "page").length }
  } catch {
    return { reachable: false, pageCount: null }
  }
}

async function browserCookies(port) {
  const versionResponse = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(LOCAL_PROBE_TIMEOUT_MS) })
  if (!versionResponse.ok) return []
  const version = await versionResponse.json()
  const socketUrl = String(version?.webSocketDebuggerUrl ?? "")
  if (!socketUrl) return []
  const connection = await openDevToolsConnection(socketUrl, { timeoutMs: CDP_TIMEOUT_MS })
  try {
    const result = await connection.send("Network.getAllCookies", {}, { timeoutMs: CDP_TIMEOUT_MS })
    return Array.isArray(result?.cookies) ? result.cookies : []
  } finally {
    connection.close()
  }
}

function cookieJarOf(cookie) {
  const jar = new Map()
  for (const part of String(cookie ?? "").split(/[;\r\n]+/)) {
    const separator = part.indexOf("=")
    if (separator <= 0) continue
    jar.set(part.slice(0, separator).trim(), part.slice(separator + 1).trim())
  }
  return jar
}

function loginCookieNames(cookie) {
  const jar = cookieJarOf(cookie)
  return COOKIE_NAMES.filter((name) => jar.has(name))
}

function isLoggedIn(cookie) {
  const jar = cookieJarOf(cookie)
  return Boolean(jar.get("koa:sess")) && Boolean(jar.get("zaccesstoken"))
}

function cookieStringOf(cookies) {
  const jar = new Map()
  for (const cookie of cookies) {
    const domain = String(cookie?.domain ?? "").replace(/^\./, "").toLowerCase()
    if (domain !== COOKIE_HOST) continue
    const name = String(cookie?.name ?? "")
    if (!COOKIE_NAMES.includes(name)) continue
    jar.set(name, String(cookie?.value ?? ""))
  }
  const header = COOKIE_NAMES.filter((name) => jar.has(name)).map((name) => `${name}=${jar.get(name)}`).join("; ")
  return isLoggedIn(header) ? header : ""
}

function accountNameOf(userInfo) {
  const corp = userInfo?.corp ?? {}
  const profile = userInfo?.profile ?? {}
  const candidates = [corp?.self?.name, userInfo?.self?.name, corp?.name, profile?.nickname]
  for (const candidate of candidates) {
    const text = String(candidate ?? "").trim()
    if (text) return text
  }
  return ""
}

function accountOf(payload, cookie) {
  const userInfo = payload?.userInfo ?? payload?.data?.userInfo
  if (!userInfo || typeof userInfo !== "object") return null
  const corp = userInfo.corp ?? {}
  const vendorUid = String(userInfo?.self?.id ?? corp?.self?.id ?? userInfo?.profile?.uid ?? "").trim()
  const corpId = String(corp?.id ?? "").trim()
  if (!vendorUid && !corpId) return null
  const stableId = vendorUid && corpId ? `${vendorUid}:${corpId}` : vendorUid || corpId
  const name = accountNameOf(userInfo) || stableId.slice(0, 8)
  return { type: "success", cookie, access: cookie, refresh: "", expires: 0, accountId: name, uid: stableId, corpId, name }
}

async function readAccount({ cookie, signal }) {
  const response = await request({ auth: { cookie }, path: "/zenstudio/api/user", method: "GET", signal })
  if (!response.ok) return null
  const payload = await response.json().catch(() => null)
  if (Number(payload?.code) !== 0) return null
  return accountOf(payload, cookie)
}

export async function awaitLogin({ port, signal, probe = probeWindow } = {}) {
  let unreachableProbes = 0
  let emptyPageProbes = 0
  const outcome = await waitForCondition(async () => {
    const probeResult = await probe(port).catch(() => ({ reachable: false, pageCount: null }))
    unreachableProbes = probeResult.reachable ? 0 : unreachableProbes + 1
    if (unreachableProbes >= CLOSED_SIGNAL_STREAK_LIMIT) return { done: true, closed: true, reason: BROWSER_CLOSED_TEXT }
    if (!probeResult.reachable) return { done: false }
    emptyPageProbes = probeResult.pageCount === 0 ? emptyPageProbes + 1 : 0
    if (emptyPageProbes >= CLOSED_SIGNAL_STREAK_LIMIT) return { done: true, closed: true, reason: BROWSER_CLOSED_TEXT }
    if (probeResult.pageCount === 0) return { done: false }
    const cookie = await browserCookies(port).then(cookieStringOf).catch(() => "")
    if (!cookie) return { done: false, reason: "登录页已打开，等待登录完成" }
    const account = await readAccount({ cookie, signal }).catch(() => null)
    if (!account) return { done: false, reason: "已读到登录 Cookie，等待账号生效" }
    return { done: true, account }
  }, { timeoutMs: LOGIN_TIMEOUT_MS, intervalMs: POLL_INTERVAL_MS, signal })
  if (outcome.done && !outcome.closed) return { account: outcome.account }
  return { error: String(outcome.reason ?? "") || "登录超时，没有在登录窗口读到有效登录 Cookie" }
}

export async function browserLogin({ signal } = {}) {
  const executable = findChromiumBrowser()
  if (!executable) return { type: "failed", error: ERROR_TEXT.browserMissing }
  let loginWindow
  try {
    loginWindow = await launchChromiumLoginWindow({
      url: LOGIN_URL,
      executable,
      profilePrefix: LOGIN_PROFILE_PREFIX,
      signal,
    })
  } catch (error) {
    return { type: "failed", error: sanitizeText(error?.message ?? error, 500) }
  }
  try {
    const outcome = await awaitLogin({ port: loginWindow.port, signal })
    if (outcome.account) return outcome.account
    return { type: "failed", error: sanitizeText(outcome.error, 500) }
  } catch (error) {
    return { type: "failed", error: sanitizeText(error?.message ?? error, 500) }
  } finally {
    await loginWindow.stop()
  }
}

function dpapiDecrypt(cipher) {
  const encoded = Buffer.from(cipher).toString("base64")
  const script =
    "Add-Type -AssemblyName System.Security; " +
    "$b=[Console]::In.ReadLine(); " +
    `if(-not $b){$b='${encoded}'}; ` +
    "[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($b), $null, 'CurrentUser'))"
  let output
  try {
    output = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "-"], {
      encoding: "utf8",
      input: script,
      timeout: 20_000,
      windowsHide: true,
    })
  } catch {
    throw new RallyError(`Windows DPAPI 解密失败；请确认当前用户与 ${provider.name} 客户端登录用户一致，或改用浏览器登录`, {
      status: 400,
      code: "dpapi_failed",
    })
  }
  return Buffer.from(String(output ?? "").trim(), "base64")
}

function localStateKey(localStateFile) {
  const state = JSON.parse(readFileSync(localStateFile, "utf8"))
  const wrapped = Buffer.from(String(state?.os_crypt?.encrypted_key ?? ""), "base64")
  if (wrapped.subarray(0, 5).toString() !== "DPAPI") {
    throw new RallyError(`${provider.name} Local State 没有 DPAPI 包裹的 Chromium AES key`, { status: 400, code: "local_state_invalid" })
  }
  const key = dpapiDecrypt(wrapped.subarray(5))
  if (key.length !== 32) {
    throw new RallyError(`${provider.name} Local State 解出的 AES key 不是 32 字节`, { status: 400, code: "local_state_invalid" })
  }
  return key
}

function decryptCookieValue(encrypted, hostKey, key) {
  const version = encrypted.subarray(0, 3).toString("ascii")
  if (version !== "v10") {
    throw new RallyError(`不支持的 ${provider.name} Cookie 加密版本 ${version || "unknown"}`, { status: 400, code: "cookie_unsupported" })
  }
  if (encrypted.length < 3 + 12 + 16) {
    throw new RallyError(`${provider.name} Cookie 密文长度不足`, { status: 400, code: "cookie_invalid" })
  }
  const nonce = encrypted.subarray(3, 15)
  const body = encrypted.subarray(15, encrypted.length - 16)
  const tag = encrypted.subarray(encrypted.length - 16)
  const decipher = createDecipheriv("aes-256-gcm", key, nonce)
  decipher.setAuthTag(tag)
  let plaintext
  try {
    plaintext = Buffer.concat([decipher.update(body), decipher.final()])
  } catch {
    throw new RallyError(`${provider.name} Cookie AES-GCM 校验失败`, { status: 400, code: "cookie_invalid" })
  }
  const expected = createHash("sha256").update(String(hostKey), "utf8").digest()
  if (plaintext.length < 32 || !plaintext.subarray(0, 32).equals(expected)) {
    throw new RallyError(`${provider.name} Cookie 明文的 host_key 前缀不匹配`, { status: 400, code: "cookie_invalid" })
  }
  return plaintext.subarray(32).toString("utf8")
}

function decryptCookieValueCbc(encrypted, hostKey, key) {
  const version = encrypted.subarray(0, 3).toString("ascii")
  if (version !== "v10") {
    throw new RallyError(`不支持的 ${provider.name} Cookie 加密版本 ${version || "unknown"}`, { status: 400, code: "cookie_unsupported" })
  }
  const decipher = createDecipheriv("aes-128-cbc", key, COOKIE_CIPHER_IV)
  let plaintext
  try {
    plaintext = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()])
  } catch {
    throw new RallyError(`${provider.name} Cookie AES-CBC 校验失败`, { status: 400, code: "cookie_invalid" })
  }
  const expected = createHash("sha256").update(String(hostKey), "utf8").digest()
  const body = plaintext.length >= 32 && plaintext.subarray(0, 32).equals(expected) ? plaintext.subarray(32) : plaintext
  return body.toString("utf8")
}

function safeStorageKey(password) {
  return pbkdf2Sync(password, SAFE_STORAGE_SALT, SAFE_STORAGE_ITERATIONS, SAFE_STORAGE_KEY_LENGTH, "sha1")
}

function macSafeStoragePassword() {
  for (const service of [`${clientDirectory()} Safe Storage`, "Chromium Safe Storage", "Chrome Safe Storage"]) {
    try {
      const output = execFileSync("security", ["find-generic-password", "-s", service, "-w"], { encoding: "utf8", windowsHide: true })
      const password = String(output ?? "").trim()
      if (password) return password
    } catch {}
  }
  throw new RallyError(`没有在 Keychain 找到 ${provider.name} Safe Storage 密钥，请改用粘贴 Cookie`, { status: 400, code: "safe_storage_missing" })
}

function linuxSafeStoragePassword() {
  for (const application of ["chrome", clientDirectory()]) {
    try {
      const output = execFileSync("secret-tool", ["lookup", "application", application], { encoding: "utf8", windowsHide: true })
      const password = String(output ?? "").trim()
      if (password) return password
    } catch {}
  }
  throw new RallyError(`没有在系统钥匙串找到 ${provider.name} Safe Storage 密钥，请改用粘贴 Cookie`, { status: 400, code: "safe_storage_missing" })
}

const COOKIE_QUERY = `SELECT host_key, name, hex(encrypted_value) AS encrypted_hex, value FROM cookies WHERE host_key LIKE '%${COOKIE_HOST}%'`

const SQLITE_DRIVER_IDS = Object.freeze(["bun:sqlite", "node:sqlite"])
const COOKIE_READ_ATTEMPT_LIMIT = 160
const OCCUPIED_RETRY_TIMES = 2
const OCCUPIED_RETRY_DELAY_MS = 300
const IMPORT_CONCURRENCY = 8

function bunSqliteReader() {
  return {
    id: "bun:sqlite",
    label: "bun:sqlite 只读打开",
    async query(databaseFile) {
      const sqlite = await import("bun:sqlite")
      const driver = typeof sqlite.Database === "function"
        ? { Open: sqlite.Database, options: { readonly: true } }
        : { Open: sqlite.DatabaseSync, options: { readOnly: true } }
      if (typeof driver.Open !== "function") throw new Error("bun:sqlite 没有可用的数据库构造函数")
      const database = new driver.Open(databaseFile, driver.options)
      try {
        return database.prepare(COOKIE_QUERY).all()
      } finally {
        database.close()
      }
    },
  }
}

function nodeSqliteReader() {
  return {
    id: "node:sqlite",
    label: "node:sqlite 只读打开",
    async query(databaseFile) {
      const { DatabaseSync } = await import("node:sqlite")
      const database = new DatabaseSync(databaseFile, { readOnly: true })
      try {
        return database.prepare(COOKIE_QUERY).all()
      } finally {
        database.close()
      }
    },
  }
}

function sqlite3CliReader() {
  return {
    id: "sqlite3",
    label: "sqlite3 命令行只读查询",
    async query(databaseFile) {
      const location = `${pathToFileURL(databaseFile).href}?mode=ro`
      const output = execFileSync(process.platform === "win32" ? "sqlite3.exe" : "sqlite3", ["-json", location, COOKIE_QUERY], {
        encoding: "utf8",
        timeout: 20_000,
        windowsHide: true,
      })
      const text = String(output ?? "").trim()
      if (!text) return []
      const rows = JSON.parse(text)
      return Array.isArray(rows) ? rows : []
    },
  }
}

export function defaultSqliteReaders() {
  return [bunSqliteReader(), nodeSqliteReader(), sqlite3CliReader()]
}

function copyCookieDatabaseToTemp(cookieDatabase) {
  const temporaryDirectory = mkdtempSync(join(tmpdir(), "magpie-workrally-cookies-"))
  try {
    writeFileSync(join(temporaryDirectory, "Cookies"), readFileSync(cookieDatabase))
    return temporaryDirectory
  } catch (error) {
    rmSync(temporaryDirectory, { recursive: true, force: true })
    throw error
  }
}

async function queryThroughReaders(readers, databaseFile) {
  const failures = []
  for (const reader of readers) {
    try {
      return { rows: await reader.query(databaseFile), failures }
    } catch (error) {
      failures.push(`${reader.label}：${sanitizeText(error?.message ?? error, COOKIE_READ_ATTEMPT_LIMIT)}`)
    }
  }
  return { rows: null, failures }
}

async function readCookieValuesOnce({ cookieDatabase, readers, copyDatabase }) {
  const failures = []
  const direct = await queryThroughReaders(readers, cookieDatabase)
  failures.push(...direct.failures)
  if (direct.rows) return { rows: direct.rows, failures }
  let temporaryDirectory = ""
  try {
    temporaryDirectory = copyDatabase(cookieDatabase)
    const copied = await queryThroughReaders(
      readers.filter((reader) => SQLITE_DRIVER_IDS.includes(reader.id)),
      join(temporaryDirectory, "Cookies"),
    )
    failures.push(...copied.failures)
    return { rows: copied.rows, failures }
  } catch (error) {
    failures.push(`内存复制副本：${sanitizeText(error?.message ?? error, COOKIE_READ_ATTEMPT_LIMIT)}`)
    return { rows: null, failures }
  } finally {
    if (temporaryDirectory) rmSync(temporaryDirectory, { recursive: true, force: true })
  }
}

function cookieValuesOf(rows, decryptValue) {
  const values = new Map()
  for (const row of rows) {
    if (!String(row?.host_key ?? "").toLowerCase().includes(COOKIE_HOST)) continue
    const name = String(row?.name ?? "")
    if (!COOKIE_NAMES.includes(name)) continue
    const encryptedHex = String(row?.encrypted_hex ?? "").trim()
    const value = encryptedHex
      ? decryptValue(Buffer.from(encryptedHex, "hex"), row.host_key)
      : String(row?.value ?? "")
    if (value) values.set(name, value)
  }
  return values
}

function waitForRetry(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export async function readCookieValues({
  cookieDatabase,
  decryptValue,
  readers = defaultSqliteReaders(),
  copyDatabase = copyCookieDatabaseToTemp,
  wait = waitForRetry,
} = {}) {
  let failures = []
  for (let attempt = 0; attempt <= OCCUPIED_RETRY_TIMES; attempt += 1) {
    if (attempt > 0) await wait(OCCUPIED_RETRY_DELAY_MS)
    const outcome = await readCookieValuesOnce({ cookieDatabase, readers, copyDatabase })
    failures = outcome.failures
    if (outcome.rows) return cookieValuesOf(outcome.rows, decryptValue)
  }
  throw new RallyError(
    `${cookieDatabase} 被客户端占用，请关闭后重试。已尝试 bun:sqlite 只读打开、node:sqlite 只读打开、sqlite3 命令行只读查询、内存复制副本读取，共 ${OCCUPIED_RETRY_TIMES + 1} 次。原因：${failures.join("；")}`,
    { status: 400, code: "sqlite_locked" },
  )
}

function cookieDirectoryOf({ platform, env, homeDirectory }) {
  if (platform === "win32") return join(env.APPDATA || join(homeDirectory, "AppData", "Roaming"), clientDirectory())
  if (platform === "darwin") return join(homeDirectory, "Library", "Application Support", clientDirectory())
  if (platform === "linux") return join(env.XDG_CONFIG_HOME || join(homeDirectory, ".config"), clientDirectory())
  return ""
}

function cookieDecryptorOf({ platform, directory }) {
  if (platform === "win32") {
    const key = localStateKey(join(directory, "Local State"))
    return (encrypted, hostKey) => decryptCookieValue(encrypted, hostKey, key)
  }
  const password = platform === "darwin" ? macSafeStoragePassword() : linuxSafeStoragePassword()
  const key = safeStorageKey(password)
  return (encrypted, hostKey) => decryptCookieValueCbc(encrypted, hostKey, key)
}

export async function importFromLocal({ platform = process.platform, env = process.env, homeDirectory = homedir(), signal } = {}) {
  const directory = cookieDirectoryOf({ platform, env, homeDirectory })
  if (!directory) return { type: "failed", error: `${platform} 的本机导入未实现，请改用粘贴 Cookie` }
  const cookieDatabase = join(directory, "Network", "Cookies")
  const requiredFiles = platform === "win32" ? [cookieDatabase, join(directory, "Local State")] : [cookieDatabase]
  if (requiredFiles.some((file) => !existsSync(file))) {
    return { type: "failed", error: `没有找到 ${provider.name} 客户端登录数据，已查 ${directory}` }
  }

  let cookie
  try {
    const decryptValue = cookieDecryptorOf({ platform, directory })
    const values = await readCookieValues({ cookieDatabase, decryptValue })
    cookie = COOKIE_NAMES.filter((name) => values.has(name)).map((name) => `${name}=${values.get(name)}`).join("; ")
  } catch (error) {
    return { type: "failed", error: sanitizeText(error?.message ?? error, 500) }
  }
  if (!isLoggedIn(cookie)) return { type: "failed", error: `${provider.name} 客户端没有 ${COOKIE_HOST} 的登录 Cookie` }

  const account = await readAccount({ cookie, signal }).catch(() => null)
  if (!account) return { type: "failed", error: `${provider.name} 本机 Cookie 已失效，请在客户端重新登录` }
  return account
}

function cookieListOfEntry(entry) {
  const text = String(entry ?? "").trim()
  if (!text) return []
  const exported = parseObjectOrNull(text)
  if (!exported) return [text]
  const bucket = exported[providerId()] ?? exported.accounts ?? exported
  const values = Array.isArray(bucket) ? bucket : Object.values(bucket ?? {})
  const cookies = []
  for (const value of values) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue
    const cookie = cookieHeader({ key: value.cookie ?? value.access ?? value.key })
    if (cookie) cookies.push(cookie)
  }
  return cookies.length > 0 ? cookies : [text]
}

async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const index = cursor
      cursor += 1
      results[index] = await worker(items[index], index)
    }
  })
  await Promise.all(runners)
  return results
}

export async function importAccounts(texts, { signal } = {}) {
  const entries = Array.isArray(texts) ? texts.map((text) => String(text ?? "").trim()).filter(Boolean) : []
  if (entries.length === 0) return [await importFromLocal({ signal })]
  const cookies = entries.flatMap(cookieListOfEntry)
  return mapWithConcurrency(cookies, IMPORT_CONCURRENCY, async (cookie) => {
    if (!cookieHeader({ key: cookie })) {
      return { type: "failed", error: "导入内容里没有可用 Cookie：需要导出账号 JSON 或 name=value 形式的 Cookie 串" }
    }
    const account = await readAccount({ cookie, signal }).catch(() => null)
    return account ?? { type: "failed", error: `${provider.name} 导入的 Cookie 无效或已失效` }
  })
}

export const _internal = { probeWindow, loginCookieNames, isLoggedIn, createLoginMethods, readCookieValues, defaultSqliteReaders }
