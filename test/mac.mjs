// The Mac app for real, on a Mac: how big its window is, where it grows, and that a drag is not a click.
// Usage: node test/mac.mjs <folder for screenshots>. It builds the app into a folder of its own, with a made-up Relay.
import assert from "node:assert/strict"
import { execFile, execFileSync, spawnSync } from "node:child_process"
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { extname, join } from "node:path"
import { promisify } from "node:util"

const web = join(import.meta.dirname, "..", "web"), looks = process.argv[2], home = mkdtempSync(join(tmpdir(), "relay-mac-"))
mkdirSync(looks, { recursive: true })
const state = {
  version: "1", contacts: [["atlas", "Atlas", "Chief of staff"], ["kit", "Kit", "Creates your bots"]].map(([id, name, role]) => ({ id, name, role, instructions: "", voice: "v", speed: 1.1, brain: "claude" })),
  talk: {}, computers: [], morning: { on: false, at: "09:00", weekends: false }, needs: [], paces: [{ upTo: 1.25, label: "Brisk" }, { upTo: 2, label: "Fast" }], voices: [{ id: "v", label: "Heart · American woman" }], calls: { state: "off", text: "" }, busy: {},
  ears: { state: "ready", text: "" }, voice: { state: "ready", text: "" }, t3: { state: "ready", text: "", access: "auto" }
}
const question = { id: "q", kind: "question", title: "Login fix", text: "Which database should the sessions go in?", threadId: "t", locked: false, at: "2026", address: "t3code://threads/a",
  questions: [{ id: "q", question: "Which?", several: false, options: ["Postgres", "Redis"].map((label) => ({ label, value: label })) }] }
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" }
const relay = createServer(({ url }, response) => {
  if (url === "/api/state") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(state))
  try {
    const file = url === "/" ? "/index.html" : url
    response.writeHead(200, { "content-type": types[extname(file)] ?? "application/octet-stream" }).end(readFileSync(join(web, file)))
  } catch { response.writeHead(404).end() }
})
await new Promise((ready) => relay.listen(4899, "localhost", ready))
const later = (ms) => new Promise((done) => setTimeout(done, ms))

// Reads the window's place and uses the mouse, which only a Mac program can do.
writeFileSync(join(home, "hand.swift"), `
import AppKit
let said = CommandLine.arguments.dropFirst().compactMap(Double.init)
func mouse(_ type: CGEventType, _ x: Double, _ y: Double) {
  CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)!.post(tap: .cghidEventTap)
  usleep(60_000)
}
if said.count >= 2 {
  mouse(.mouseMoved, said[0], said[1]); mouse(.leftMouseDown, said[0], said[1])
  if said.count == 4 { for i in 1...10 { let part = Double(i) / 10; mouse(.leftMouseDragged, said[0] + (said[2] - said[0]) * part, said[1] + (said[3] - said[1]) * part) } }
  mouse(.leftMouseUp, said.count == 4 ? said[2] : said[0], said.count == 4 ? said[3] : said[1])
}
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]]
for window in windows where window[kCGWindowOwnerName as String] as? String == "Relay" && window[kCGWindowLayer as String] as? Int == 3 {
  let box = CGRect(dictionaryRepresentation: window[kCGWindowBounds as String] as! CFDictionary)!
  print("[\\(box.minX),\\(box.minY),\\(box.width),\\(box.height),\\(NSScreen.main!.frame.width)]")
}`)
execFileSync("xcrun", ["swiftc", join(home, "hand.swift"), "-o", join(home, "hand")], { stdio: "inherit", timeout: 90_000 })
const hand = (...at) => {
  const [x, y, width, height, screen] = JSON.parse(execFileSync(join(home, "hand"), at.map(String), { timeout: 10_000 }).toString().split("\n")[0] || "[]")
  return { x, y, width, height, right: x + width, screen }
}
const until = async (what, right) => {
  let box
  for (let i = 0; i < 60; i++, await later(250)) if (right((box = hand()))) {
    await later(400)
    spawnSync("screencapture", ["-x", join(looks, `${what.replaceAll(" ", "-")}.png`)], { timeout: 10_000 })
    console.log(what, JSON.stringify(box))
    return box
  }
  spawnSync("screencapture", ["-x", join(looks, "failed.png")], { timeout: 10_000 })
  assert.fail(`${what}: ${JSON.stringify(box)}`)
}
const narrow = ({ width, height }) => width === 184 && height === 44, wide = ({ width, height }) => width === 280 && height > 100

try {
  // Not the waiting kind: the installer asks this same program for its files.
  const { stdout } = await promisify(execFile)("sh", [join(web, "mac", "install.sh"), "http://localhost:4899"], { timeout: 90_000, env: { ...process.env, HOME: home } })
  console.log(stdout.trim())
  const first = await until("closed", narrow)
  state.needs = [question]
  const card = await until("card", wide)
  assert.equal(card.right, first.right, "on the right of the screen it grows to the left")
  assert.equal(card.y, first.y)
  state.needs = []
  assert.deepEqual(await until("closed again", narrow), first)

  hand(first.x + 20, first.y + 22) // the face
  const open = await until("bots", wide)
  assert.equal(open.right, first.right)
  hand(open.x + 80, open.y + 22) // the name
  assert.deepEqual(await until("closed by the name", narrow), first)

  hand(first.x + 80, first.y + 22, 180, 300)
  const moved = await until("moved", narrow)
  assert.ok(Math.abs(moved.x - 100) < 4 && Math.abs(moved.y - 278) < 4, JSON.stringify(moved))
  await later(1000)
  assert.ok(narrow(hand()), "a drag must not open the panel")
  hand(moved.x + 80, moved.y + 22)
  assert.equal((await until("bots on the left", wide)).x, moved.x, "on the left of the screen it grows to the right")
  console.log("The Mac app works.")
} finally {
  spawnSync("osascript", ["-e", 'tell application id "app.relay.pill" to quit'], { timeout: 10_000 })
  relay.close()
  relay.closeAllConnections()
}
