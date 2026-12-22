// The page in a real browser, as the Mac app shows it, with a made-up Relay behind it: writing, replies, copies, pins,
// notices, updates and the activity log. Usage: PLAYWRIGHT=<path to playwright's index.mjs> node test/page.mjs webkit|chrome
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import { extname, join } from "node:path"

const web = join(import.meta.dirname, "..", "web"), name = process.argv[2] ?? "webkit"
const bot = (id, name, role) => ({ id, name, role, instructions: "", voice: "v", speed: 1.1, brain: "claude" })
const state = {
  version: "1.0.0", contacts: [bot("atlas", "Atlas", "Chief of staff"), bot("kit", "Kit", "Creates your bots")], talk: {}, needs: [], computers: [], busy: {},
  morning: { on: false, at: "09:00", weekends: false }, paces: [{ upTo: 1.25, label: "Brisk" }, { upTo: 2, label: "Fast" }], voices: [{ id: "v", label: "Heart" }], calls: { state: "off", text: "" },
  ears: { state: "ready", text: "" }, voice: { state: "ready", text: "" }, t3: { state: "ready", text: "", access: "auto" }
}
const tools = [{ id: "screen", state: "missing", reach: "off" }, { id: "chrome", state: "missing", reach: "on" }, { id: "apps", state: "ready", reach: "off" }, { id: "server:linear", state: "ready", reach: "on" }, { id: "codex", state: "ready", reach: "on", app: "ChatGPT" }]
let allowed = false
const asked = [], details = "All good, see [Login fix](t3-thread://v2/env/a).\n\n- first\n- second\n\n<img src=x onerror=alert(1)>"
let fails = false
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }
const relay = createServer(async (request, response) => {
  let body = ""
  for await (const chunk of request) body += chunk
  const { method, url } = request, json = (value) => response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value))
  if (url === "/api/state") return json(state)
  if (url === "/api/journal" && method === "GET") return json([{ at: "2026-12-22T08:00:00Z", kind: "work", text: "Atlas worked", seconds: 12, about: "Secret plan" }, { at: "2026-12-22T08:01:00Z", kind: "problem", text: "OpenAI did not answer." }, { at: "2026-12-22T08:02:00Z", kind: "bot", text: "Atlas created Nora", change: "c1" }])
  if (url === "/api/integrations") return json(tools)
  if (url.startsWith("/api/")) asked.push(`${method} ${url} ${body}`)
  if (url === "/api/update") state.update = { version: "2.0.0", state: "installing" }
  if (url === "/api/morning" && method === "PATCH") Object.assign(state.morning, JSON.parse(body))
  if (url === "/api/screen") Object.assign(tools[0], method === "POST" ? { state: "ready", version: "1.4.1", allowed: {} } : { state: "missing" })
  if (url.startsWith("/api/integrations/")) {
    const tool = tools.find(({ id }) => id === decodeURIComponent(url.slice(18)))
    if (allowed) tool.reach = JSON.parse(body).reach
    return json({ done: allowed })
  }
  if (!url.endsWith("/turn")) {
    if (url.startsWith("/api/")) return json({})
    try {
      const file = url === "/" ? "/index.html" : url
      return response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(readFileSync(join(web, file)))
    } catch { return response.writeHead(404).end() }
  }
  const say = (event) => response.write(`${JSON.stringify(event)}\n`)
  response.writeHead(200, { "content-type": "application/x-ndjson" })
  say({ type: "heard", text: body })
  if (fails) say({ type: "fault", text: "Claude did not answer." })
  else {
    state.talk = { atlas: [{ from: "you", text: body, at: "1" }, { from: "bot", text: details, at: "2" }] }
    say({ type: "say", text: "All good." })
    say({ type: "copy", text: "for the clipboard" })
  }
  response.end()
})
await new Promise((ready) => relay.listen(0, "localhost", ready))

const { chromium, webkit } = await import(process.env.PLAYWRIGHT ?? "playwright")
const browser = await (name === "webkit" ? webkit.launch() : chromium.launch({ channel: "chrome" }))
try {
  const page = await (await browser.newContext({ viewport: { width: 280, height: 540 } })).newPage()
  page.setDefaultTimeout(8000)
  let broken
  page.on("pageerror", (error) => { broken = error })
  await page.addInitScript(() => { window.said = []; (window.webkit ??= {}).messageHandlers = { relay: { postMessage: (said) => window.said.push(said) } } })
  await page.clock.install()
  await page.goto(`http://localhost:${relay.address().port}`)
  await page.waitForSelector("#who .face")
  const told = (key) => page.evaluate((key) => window.said.filter((said) => said[key] !== undefined).map((said) => said[key]), key)
  /** The page asked Relay for this, perhaps a moment after the click. */
  const sent = async (is) => {
    for (let i = 0; i < 80 && !asked.some(is); i++) await new Promise((later) => setTimeout(later, 25))
    assert.ok(asked.some(is), `${is} in ${asked.slice(-3).join(" | ")}`)
  }
  const box = (selector) => page.locator(selector).first().boundingBox()
  /** The page looks every 3 seconds. */
  const next = () => page.clock.runFor(3100)

  // The one button: its picture is in the middle.
  const [mic, picture] = [await box("#mic"), await page.locator("#mic svg:visible").first().boundingBox()]
  for (const [at, length] of [["x", "width"], ["y", "height"]]) assert.ok(Math.abs(mic[at] + mic[length] / 2 - picture[at] - picture[length] / 2) <= 1, `the microphone is not in the middle: ${JSON.stringify([mic, picture])}`)

  // Nothing is squeezed, also when the window is still too small for it.
  await page.setViewportSize({ width: 280, height: 120 })
  await page.click("#who")
  for (const row of await page.locator(".bot").all()) assert.ok(await row.evaluate((node) => node.scrollHeight <= node.clientHeight), "a bot's row is cut")
  await page.setViewportSize({ width: 280, height: 540 })

  // Writing instead of talking. The reply shows its text, its links and its details, and never runs what is in it.
  await page.click("#chat")
  await page.fill("#words", "What is new?")
  await page.press("#words", "Enter")
  await page.waitForSelector(".reply .detail li >> text=second")
  assert.ok(asked.includes("POST /api/contacts/atlas/turn What is new?"))
  assert.equal(await page.inputValue("#words"), "")
  assert.equal(await page.locator(".reply").count(), 1, "one reply is one message")
  assert.equal(await page.locator(".reply img").count(), 0)
  await page.click(".reply a:text-is('Login fix')")
  assert.deepEqual(await told("open"), ["t3code://threads/env/a"])
  assert.deepEqual(await told("copy"), ["for the clipboard"])
  await page.waitForSelector("#notice.good >> text=Copied to clipboard")
  await page.clock.runFor(4100)
  assert.ok(!(await page.isVisible("#notice")), "good news goes away")
  await page.click(".block .tool")
  await page.click(".reply > .tools [aria-label=Copy]")
  assert.deepEqual((await told("copy")).slice(1), ["- first\n- second", details])

  // A pin stays when the talk moves on.
  await page.click(".reply [aria-label='Keep at the top']")
  state.talk = { atlas: [{ from: "you", text: "Thanks", at: "3" }, { from: "bot", text: "You are welcome.", at: "4" }] }
  await next()
  await page.waitForSelector(".reply >> text=You are welcome.")
  assert.equal(await page.innerText(".pin summary"), "Atlas: All good, see Login fix.")
  await page.click(".pin summary")
  await page.click("text=Unpin")
  await page.waitForSelector(".pin", { state: "detached" })

  // A reply that gets longer keeps its place on the page. Building it again for every word would blink.
  await page.evaluate(() => { document.querySelector(".reply").mark = 1 })
  state.busy = { atlas: "Thinking" }
  for (const more of [" Bye.", " Bye. See you."]) {
    state.talk = { atlas: [...state.talk.atlas.slice(0, 1), { from: "bot", text: `You are welcome.${more}`, at: `5${more}` }] }
    await next()
    await page.waitForSelector(`.reply >> text=You are welcome.${more}`)
    assert.ok(await page.evaluate(() => document.querySelector(".reply").mark === 1), "the reply was built again")
  }
  await page.click(".reply > .tools [aria-label=Copy]")
  assert.equal((await told("copy")).at(-1), "You are welcome. Bye. See you.", "a changed reply copies its new words")

  // What the bot does now, and the way to stop it.
  state.busy = { atlas: "Searching Slack" }
  await next()
  await page.waitForSelector(".chip >> text=Searching Slack…")
  await page.click("text=Stop")
  state.busy = {}
  await next()
  await page.waitForSelector(".chip", { state: "detached" })
  await sent((line) => line.startsWith("POST /api/contacts/atlas/stop"))

  // A problem says what to do next.
  fails = true
  await page.fill("#words", "Once more")
  await page.press("#words", "Enter")
  await page.waitForSelector("#notice:not(.good) >> text=Claude did not answer.")
  fails = false
  await page.click("text=Try again")
  await page.waitForSelector("#notice.good")
  assert.equal(asked.filter((line) => line.endsWith("turn Once more")).length, 2)

  // The Mac shows a notice once for each new card.
  await page.click("#close")
  const need = { id: "n1", kind: "question", title: "Login fix", text: "Which database?", threadId: "t", locked: false, at: "2026", address: "t3code://threads/a", computer: "Studio",
    questions: [{ id: "q", question: "Which?", several: false, options: [{ label: "Redis", value: "Redis" }] }] }
  state.needs = [need]
  await next()
  await page.waitForSelector("#needs >> text=On Studio")
  await next()
  assert.deepEqual((await told("notify")).map(({ id, title }) => [id, title]), [["n1", "Login fix has a question"]])
  await page.click("#needs >> text=Redis")
  state.needs = []
  await next()
  await page.waitForSelector("#needs", { state: "hidden" })
  await sent((line) => line === 'POST /api/needs {"id":"n1","answer":"Redis"}')

  // A new version is one press.
  state.update = { version: "2.0.0", state: "ready" }
  await next()
  await page.click("#who")
  await page.click("#fresh >> text=Update")
  await page.waitForSelector("#fresh >> text=Getting Relay 2.0.0")
  await sent((line) => line.startsWith("POST /api/update"))
  delete state.update

  // The settings: the morning brief, the size, and the log, whose report leaves out the names of threads.
  await page.click("#gear")
  await page.click("summary:has-text('Morning brief')")
  await page.click("label:has-text('Every morning') input")
  await page.waitForSelector("input[type=time]")
  await sent((line) => line === 'PATCH /api/morning {"on":true}')
  // Integrations: what is there, getting what is missing, and the one step in T3 Code.
  await page.click("summary:has-text('Integrations')")
  const item = (name) => page.locator(`.item:has(b:text-is("${name}"))`)
  await item("Claude in Chrome").getByText("Needs Google Chrome and the Claude extension").waitFor()
  await item("Codex computer use").getByText("it can click too").waitFor()
  await page.click("text=Get the extension")
  assert.deepEqual(await told("link"), ["https://claude.ai/chrome"])
  await item("Your screen").getByText("Install", { exact: true }).click()
  await item("Your screen").getByText("Installed: agent-desktop 1.4.1").waitFor()
  await item("Your screen").locator("select").selectOption("look")
  await page.click("text=Allow it")
  await sent((line) => line === 'POST /api/t3 {"tools":true,"inBrowser":true}')
  Object.assign(tools[0], { reach: "look", allowed: { see: false, use: true } })
  allowed = true
  await next()
  await page.waitForSelector("text=Allow it", { state: "detached" })
  await item("Your screen").getByText("turn on T3 Code under Screen Recording").waitFor()
  await item("Your apps").locator("input").check()
  await page.click("label:has-text('linear') input")
  await page.waitForSelector("summary:has-text('Integrations') >> text=3 on")
  assert.deepEqual(tools.map(({ reach }) => reach), ["look", "on", "on", "off", "on"])
  await item("Codex computer use").locator("input").uncheck()
  await page.waitForSelector("summary:has-text('Integrations') >> text=2 on")
  await item("Your screen").getByText("Try it", { exact: true }).click()
  await sent((line) => /turn Take a screenshot/.test(line))
  await page.click("#gear")
  await page.click("summary:has-text('Look and notices')")
  await page.selectOption("label:has-text('Size') select", "1.3")
  assert.equal((await told("zoom")).at(-1), 1.3)
  await page.click("summary:has-text('Activity')")
  await page.waitForSelector(".log .bad >> text=OpenAI did not answer.")
  assert.ok(await page.isVisible(".log >> text=Secret plan"))
  await page.click("text=Copy a report")
  const report = (await told("copy")).at(-1)
  assert.match(report, /Atlas worked · 12 s/)
  assert.doesNotMatch(report, /Secret plan/)
  await page.locator(".log div:has-text('Atlas created Nora')").getByText("Undo").click()
  await page.waitForFunction(() => document.querySelector(".log"))
  await sent((line) => line.startsWith("POST /api/changes/c1/undo"))
  // A bot wants something, and the user decides on its card.
  state.needs = [{ id: "bots:x", kind: "change", title: "Atlas wants to create Nora", text: "Writing coach.", more: "You help with words.", threadId: "", locked: false, at: "2026-12-22T08:03:00Z", questions: [{ id: "yes", question: "Shall Atlas create Nora?", several: false, options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }] }] }]
  await next()
  await page.click("#close")
  await page.waitForSelector("#needs >> text=Atlas wants to create Nora")
  await page.click("#needs >> text=What it is told")
  assert.ok(await page.isVisible("#needs >> text=You help with words."))
  await page.locator("#needs").getByText("Yes", { exact: true }).click()
  await sent((line) => line === 'POST /api/needs {"id":"bots:x","answer":"yes"}')
  state.needs = []
  await page.click("#who")
  await page.click("#gear")
  // A live voice follows words, so the speed is one too.
  assert.ok(await page.isVisible("text=1.10×"))
  state.calls = { state: "ready", way: "openai", text: "your key" }
  await next()
  await page.waitForSelector("output:text-is('Brisk')")
  await page.locator("input[type=range]").fill("1.5")
  await page.waitForSelector("output:text-is('Fast')")
  if (broken) throw broken
  console.log(`${name}: the page works`)
} finally {
  await browser.close()
  relay.close()
  relay.closeAllConnections()
}
