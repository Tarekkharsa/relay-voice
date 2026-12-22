/**
 * Stands between a bot and agent-desktop, the program that sees the screen and uses the apps on it. agent-desktop
 * offers everything it can do. This lets through only what the user chose in Relay, whatever the bot asks for.
 * T3 Code starts it for the bots: node ScreenGate.ts look|act <folder of agent-desktop>
 */
import { execFile, spawn } from "node:child_process"
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { createInterface } from "node:readline"

export type Level = "look" | "act"

const look = ["snapshot", "find", "get", "is", "screenshot", "list_windows", "list_displays", "list_apps", "list_surfaces", "wait", "permissions", "skills_list", "skills_get"]
// Never the clipboard, which can hold a password, nor the tools that run other programs or many steps at once.
const act = [...look, "click", "right_click", "type", "set_value", "clear", "focus", "select", "toggle", "check", "uncheck", "expand", "collapse", "scroll", "scroll_to", "press", "launch", "close_app", "focus_window", "resize_window", "move_window", "minimize", "maximize", "restore", "open_system_surface"]
const allowed: Record<Level, ReadonlySet<string>> = { look: new Set(look.map((name) => `desktop_${name}`)), act: new Set(act.map((name) => `desktop_${name}`)) }
/** Inputs that write files, start programs in a special way, or skip a safety check. */
const closed: Record<string, ReadonlyArray<string>> = {
  desktop_screenshot: ["output_path"],
  desktop_launch: ["args", "env", "cwd", "cdp"],
  desktop_close_app: ["force"],
  desktop_press: ["force"]
}

const isObject = (value: unknown): value is Record<string, any> => typeof value === "object" && value !== null && !Array.isArray(value)
const parse = (line: string): Record<string, any> | undefined => {
  try { const value: unknown = JSON.parse(line); return isObject(value) ? value : undefined } catch { return undefined }
}
const without = (value: unknown, names: ReadonlyArray<string>) =>
  isObject(value) ? Object.fromEntries(Object.entries(value).filter(([name]) => !names.includes(name))) : value

/** What the bot sends: pass it on, or answer it here. Pure. */
export const fromBot = (level: Level, line: string): { readonly pass: string } | { readonly answer: string } | undefined => {
  const message = parse(line)
  if (message === undefined) return undefined
  if (message.method !== "tools/call") return { pass: JSON.stringify(message) }
  const name = String(message.params?.name)
  if (!allowed[level].has(name)) {
    const text = allowed.act.has(name)
      ? "The user lets you look at the screen, not use it. They can change that in Relay: Settings, Integrations, Your screen."
      : "Relay does not offer this tool."
    return { answer: JSON.stringify({ jsonrpc: "2.0", id: message.id, result: { isError: true, content: [{ type: "text", text }] } }) }
  }
  return { pass: JSON.stringify({ ...message, params: { ...message.params, name, arguments: without(message.params.arguments, closed[name] ?? []) } }) }
}

/** What agent-desktop answers. A list of tools gets shorter. Pure. */
export const toBot = (level: Level, line: string): string | undefined => {
  const message = parse(line)
  if (message === undefined) return undefined
  const tools: unknown = message.result?.tools
  if (!Array.isArray(tools)) return JSON.stringify(message)
  const kept = tools.filter((tool) => allowed[level].has(tool?.name)).map((tool) => {
    const { properties, ...rest } = tool.inputSchema ?? {}
    return { ...tool, inputSchema: { ...rest, properties: without(properties, closed[tool.name] ?? []) } }
  })
  return JSON.stringify({ ...message, result: { ...message.result, tools: kept } })
}

if (import.meta.main) {
  const [level, place] = process.argv.slice(2)
  if ((level !== "look" && level !== "act") || place === undefined) throw new Error("Usage: ScreenGate.ts look|act <folder>")
  // An installed Relay reaches its data through a link. agent-desktop keeps what it saw in a private folder, and refuses
  // one that lies behind a link.
  const folder = realpathSync(place), state = join(folder, "state")
  mkdirSync(state, { recursive: true, mode: 0o700 })
  chmodSync(state, 0o700)
  const program = join(folder, "agent-desktop"), env = { ...process.env, AGENT_DESKTOP_HOME: state }
  /** macOS gives these permissions to T3 Code, because T3 Code started this. Relay itself cannot ask, so it reads them here. */
  let last = 0
  const tell = () => {
    if (Date.now() - last < 5_000) return
    last = Date.now()
    execFile(program, ["permissions"], { env, timeout: 10_000 }, (_, text) => {
      const data = parse(text)?.data
      if (isObject(data)) try { writeFileSync(join(folder, "allowed.json"), JSON.stringify({ use: data.accessibility?.state, see: data.screen_recording?.state })) } catch {}
    })
  }
  const child = spawn(program, ["mcp"], { env, stdio: ["pipe", "pipe", "inherit"] })
  child.on("error", (error) => { console.error(error.message); process.exit(1) }).on("exit", (code) => process.exit(code ?? 1))
  child.stdin.on("error", () => {})
  createInterface({ input: child.stdout }).on("line", (line) => {
    const text = toBot(level, line)
    if (text !== undefined) process.stdout.write(text + "\n")
  })
  createInterface({ input: process.stdin }).on("line", (line) => {
    const next = fromBot(level, line)
    if (next === undefined) return
    if ("answer" in next) return void process.stdout.write(next.answer + "\n")
    child.stdin.write(next.pass + "\n")
    tell()
  }).on("close", () => child.kill())
}
