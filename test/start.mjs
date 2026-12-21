// The first start, as a new user sees it: press Connect, bring the code to T3 Code, approve. In a real browser, because
// each has its own rules for copying and for new tabs. The `t3` command is only where T3 Code's own app keeps it.
// Usage: PLAYWRIGHT=<path to playwright's index.mjs> node test/start.mjs webkit|chrome|panel
// `panel` is the browser inside T3 Code, a plain Chromium. There, T3 Code's page takes the place of Relay's.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"

const root = join(import.meta.dirname, "..")
const port = 4877, relay = `http://localhost:${port}`

// Stands in for T3 Code: its sign-in page, and just enough of its tools.
const t3 = createServer(async (request, response) => {
  let text = ""
  for await (const chunk of request) text += chunk
  const { pathname, searchParams } = new URL(request.url, "http://t3")
  const reply = (value, headers = {}) => response.writeHead(200, { "content-type": "application/json", ...headers }).end(JSON.stringify(value))
  if (pathname === "/oauth/mcp/register") return reply({ client_id: "relay-1" })
  if (pathname === "/oauth/mcp/token") return reply({ access_token: "secret", token_type: "Bearer", expires_in: 100 })
  if (pathname === "/oauth/mcp/authorize") {
    const back = `${searchParams.get("redirect_uri")}?code=good&state=${searchParams.get("state")}`
    return response.writeHead(200, { "content-type": "text/html" }).end(`<input autofocus><button onclick="location.replace(${JSON.stringify(back).replaceAll('"', "'")})">Approve</button>`)
  }
  const { id, method } = JSON.parse(text || "{}")
  return method === "initialize" ? reply({ jsonrpc: "2.0", id, result: {} }, { "mcp-session-id": "s" }) : reply({ jsonrpc: "2.0", id, result: { structuredContent: { runtimeMode: "auto", threads: [], projects: [] } } })
})
await new Promise((ready) => t3.listen(0, "127.0.0.1", ready))

/** Runs Relay for a user who has T3 Code's app, or for one whose `t3` command is nowhere. */
const withRelay = async (hasApp, use) => {
  const home = mkdtempSync(join(tmpdir(), "relay-start-"))
  if (hasApp) {
    mkdirSync(join(home, ".t3", "bin"), { recursive: true })
    cpSync(join(root, "test", "fake-t3.mjs"), join(home, ".t3", "bin", "t3"))
  }
  mkdirSync(join(root, "data", "empty"), { recursive: true })
  const server = spawn(process.execPath, ["src/main.ts"], {
    cwd: root,
    stdio: ["ignore", "ignore", "inherit"],
    env: { HOME: home, PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, RELAY_PORT: port, RELAY_FILE: join(home, "relay.json"), RELAY_HOME: join(home, "Relay"), RELAY_T3_URL: `http://127.0.0.1:${t3.address().port}`, RELAY_TAILSCALE: "/bin/false" }
  })
  const ended = new Promise((done) => server.on("exit", done))
  try {
    for (let i = 0; !(await fetch(`${relay}/api/state`).then((r) => r.ok, () => false)); i++) {
      assert.ok(i < 60, "Relay did not start")
      await new Promise((later) => setTimeout(later, 250))
    }
    await use()
  } finally {
    server.kill()
    await ended
  }
}

const name = process.argv[2] ?? "webkit"
const { chromium, webkit } = await import(process.env.PLAYWRIGHT ?? "playwright")
const browser = await (name === "webkit" ? webkit.launch() : chromium.launch({ channel: name === "chrome" ? "chrome" : undefined }))
try {
  const visit = async () => {
    const context = await browser.newContext(name !== "webkit" ? { permissions: ["clipboard-read", "clipboard-write"] } : {})
    context.setDefaultTimeout(10_000)
    const page = await context.newPage()
    page.on("pageerror", (error) => { throw error })
    await page.goto(relay)
    await page.click("text=Connect")
    return { context, page }
  }
  await withRelay(true, async () => {
    const { context, page } = await visit()
    assert.equal(await page.innerText("#setup b"), "FULL") // good for every access the user can choose
    const [consent] = await Promise.all([name === "panel" ? page : context.waitForEvent("page"), page.click("text=Copy code and open T3 Code")])
    await consent.click("input")
    await consent.keyboard.press("ControlOrMeta+V")
    const pasted = await consent.inputValue("input")
    console.log(`${name}: pasted "${pasted}"`)
    assert.equal(pasted, "FULL")
    if (consent !== page) assert.ok(await page.isVisible("#setup b"), "the code must stay on the screen")
    await consent.click("text=Approve")
    await consent.waitForURL(`${relay}/**`)
    await page.waitForSelector("#setup", { state: "hidden" })
    await consent.waitForSelector("#setup", { state: "hidden" })
    assert.equal((await (await fetch(`${relay}/api/state`)).json()).t3.state, "ready")
  })
  await withRelay(false, async () => {
    const { page } = await visit()
    await page.waitForSelector("text=Create link")
    assert.ok(await page.isVisible("text=Open T3 Code"))
  })
  console.log(`${name}: a new user gets connected`)
} finally {
  await browser.close()
  t3.close()
}
