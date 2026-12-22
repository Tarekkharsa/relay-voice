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

let level = "auto" // what the user approves on T3 Code's page
// Stands in for T3 Code: its sign-in page, and just enough of its tools.
const t3 = createServer(async (request, response) => {
  let text = ""
  for await (const chunk of request) text += chunk
  const { pathname, searchParams } = new URL(request.url, "http://t3")
  const reply = (value, headers = {}) => response.writeHead(200, { "content-type": "application/json", ...headers }).end(JSON.stringify(value))
  if (pathname === "/oauth/mcp/register") return reply({ client_id: "relay-1" })
  if (pathname === "/oauth/mcp/token") return reply({ access_token: "secret", token_type: "Bearer", expires_in: 100 })
  if (pathname.startsWith("/oauth/") && pathname.endsWith("/revoke")) return reply({})
  if (pathname === "/oauth/mcp/authorize") {
    const back = `${searchParams.get("redirect_uri")}?code=good&state=${searchParams.get("state")}`
    return response.writeHead(200, { "content-type": "text/html" }).end(`<input autofocus><button onclick="location.replace(${JSON.stringify(back).replaceAll('"', "'")})">Approve</button>`)
  }
  const { id, method } = JSON.parse(text || "{}")
  return method === "initialize" ? reply({ jsonrpc: "2.0", id, result: {} }, { "mcp-session-id": "s" }) : reply({ jsonrpc: "2.0", id, result: { structuredContent: { runtimeMode: level, threads: [], projects: [] } } })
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
  process.once("exit", () => server.kill()) // also when the test itself breaks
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
  const t3Now = async () => (await (await fetch(`${relay}/api/state`)).json()).t3
  const visit = async (asPill = false) => {
    const context = await browser.newContext(name !== "webkit" ? { permissions: ["clipboard-read", "clipboard-write"] } : {})
    context.setDefaultTimeout(10_000)
    const page = await context.newPage()
    page.on("pageerror", (error) => { throw error })
    if (asPill) {
      await page.exposeFunction("toMacApp", async (said) => { if (said.browser) await (await context.newPage()).goto(relay) })
      await page.addInitScript(() => { (window.webkit ??= {}).messageHandlers = { relay: { postMessage: (said) => window.toMacApp(said) } } })
    }
    await page.goto(relay)
    if (!asPill) await page.click("text=Connect")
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
    assert.equal((await t3Now()).state, "ready")
    if (consent !== page) await consent.close()
    // The same page can connect again, with a new code.
    page.on("dialog", (dialog) => dialog.accept())
    if (!(await page.isVisible("text=Disconnect T3 Code"))) await page.click("#gear")
    await page.click("summary:has-text('T3 Code')")
    await page.click("text=Disconnect T3 Code")
    await page.click("#setup >> text=Connect")
    await page.waitForSelector("#setup b")
  })
  // The Mac app's window cannot show T3 Code's page. It opens Relay in the browser, which goes on by itself.
  if (name !== "panel") await withRelay(true, async () => {
    const { context, page: pill } = await visit(true)
    const approve = async (tab, chosen) => {
      const [consent] = await Promise.all([context.waitForEvent("page"), tab.click("text=Copy code and open T3 Code")])
      level = chosen
      await consent.click("text=Approve")
      await consent.waitForURL(`${relay}/**`)
      await consent.waitForSelector(`#notice.good >> text=${chosen === "auto" ? "Auto" : "Full access"}`)
      await consent.close()
    }
    const goOn = async (choose) => {
      const [tab] = await Promise.all([context.waitForEvent("page"), choose()])
      await tab.waitForSelector("b:text-is('FULL'):visible")
      return tab
    }
    const tab = await goOn(() => pill.click("#setup >> text=Connect"))
    await approve(tab, "auto")
    await pill.click("#who")
    await pill.click("#gear")
    await pill.click("summary:has-text('T3 Code')")
    await pill.waitForSelector("text=Disconnect T3 Code")
    await tab.close()
    const again = await goOn(() => pill.selectOption("label:has-text('Access') select", "full-access"))
    assert.equal(await pill.inputValue("label:has-text('Access') select"), "auto", "not before T3 Code allows it")
    await approve(again, "full-access")
    for (const page of [pill, again]) {
      await page.waitForSelector("b:text-is('FULL')", { state: "detached" }) // a used code must not stay on the screen
      await page.waitForSelector("text=With full access, your bots can")
      assert.equal(await page.inputValue("label:has-text('Access') select"), "full-access")
    }
    assert.equal((await t3Now()).access, "full-access")
    // Less, and back again: T3 Code allowed it before, so nothing opens.
    for (const wanted of ["auto", "full-access"]) {
      await pill.selectOption("label:has-text('Access') select", wanted)
      for (let i = 0; (await t3Now()).access !== wanted; i++) {
        assert.ok(i < 20, `access did not become ${wanted}`)
        await new Promise((later) => setTimeout(later, 100))
      }
    }
    assert.equal(context.pages().length, 2)
    // The same for a key: the browser shows the field at once. Later pages do not.
    await pill.click("text=API key")
    const [keyTab] = await Promise.all([context.waitForEvent("page"), pill.click("text=Add my key")])
    await keyTab.waitForSelector("input[type=password]")
    await keyTab.reload()
    await keyTab.waitForSelector("text=Need another one?")
    assert.ok(!(await keyTab.isVisible("input[type=password]")))
    // Relay breaks for a moment and comes back as a newer version. The pill goes on by itself, with the new page.
    await pill.evaluate(() => { window.old = true })
    let answers = 0
    await pill.route("**/api/state", async (route) => {
      if (++answers <= 2) return route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" })
      const response = await route.fetch()
      return route.fulfill({ response, json: { ...(await response.json()), version: "99.0.0" } })
    })
    await pill.waitForSelector("text=Relay is not running")
    await pill.waitForFunction(() => window.old === undefined && document.querySelector("#who .face"))
    assert.ok(!(await pill.isVisible("#notice")))
    await pill.unrouteAll({ behavior: "ignoreErrors" }) // Relay stops now, maybe in the middle of an answer.
  })
  level = "auto"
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
