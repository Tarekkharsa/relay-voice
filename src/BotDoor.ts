/**
 * Carries the words between a bot and Relay's bot tools. T3 Code starts one for each thread, and gives it the thread's id,
 * which a tool server on the web would not get: node BotDoor.ts <port of Relay>
 */
import { createInterface } from "node:readline"

const [port] = process.argv.slice(2), thread = process.env.T3CODE_THREAD_ID ?? ""
let last: Promise<void> = Promise.resolve()
createInterface({ input: process.stdin }).on("line", (line) => {
  // In order, so a bot that asks twice gets its answers in the same order.
  last = last.then(async () => {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/bots`, { method: "POST", headers: { "x-relay": "1", "x-thread": thread, "content-type": "application/json" }, body: line })
      const answer = await response.text()
      if (response.status === 200) process.stdout.write(`${answer}\n`)
      else if (response.status !== 202) throw new Error(`Relay said ${response.status}.`)
    } catch {
      let id: unknown = null
      try { id = JSON.parse(line).id ?? null } catch {}
      if (id !== null) process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32000, message: "Relay does not answer. Is it running?" } })}\n`)
    }
  })
})
