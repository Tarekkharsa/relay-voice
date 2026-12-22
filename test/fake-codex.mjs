#!/usr/bin/env node
// Speaks just enough of the Codex app-server protocol to misbehave on request.
import { existsSync, readFileSync } from "node:fs"
import { createInterface } from "node:readline"
let trusted = ""
let account = process.env.FAKE_ACCOUNT ? { type: process.env.FAKE_ACCOUNT, email: "me@example.com", planType: "plus" } : null
const send = (value) => console.log(JSON.stringify(value))
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === "initialize") send({ id, result: {} })
  // As the real one: the user turned it on for everybody, and a folder's own file counts only once the folder is trusted.
  if (method === "config/read") {
    const file = `${params.cwd}/.codex/config.toml`, off = trusted === params.cwd && existsSync(file) && readFileSync(file, "utf8").includes("enabled = false")
    send({ id, result: { config: { plugins: { "unified-computer-use@openai-bundled": { enabled: !off } } } } })
  }
  if (method === "config/value/write") { trusted = JSON.parse(/^projects\.(".*")\.trust_level$/.exec(params.keyPath)[1]); send({ id, result: {} }) }
  if (method === "account/read") send({ id, result: { account } })
  if (method === "account/login/start") {
    send({ id, result: { type: params.type, loginId: "1", verificationUrl: "https://auth.test", userCode: "AB-12" } })
    account = { type: "chatgpt", email: "new@example.com", planType: "pro" }
    setTimeout(() => send({ method: "account/login/completed", params: { success: true } }), 50)
  }
  if (method === "account/logout") throw new Error("Relay must never sign the user out of Codex.")
  if (method === "thread/start") send({ id, result: { thread: { id: "t" } } })
  if (method === "thread/realtime/start") {
    if (params.transport.sdp === "limit") send({ method: "thread/realtime/error", params: { message: "usage limit reached" } })
    else send({ method: "thread/realtime/sdp", params: { sdp: `answer to ${params.transport.sdp}` } })
    send({ id, result: {} })
  }
  if (method === "thread/realtime/appendText") {
    const asked = params.text.replace("[Relay] ", "")
    const said = (role, text) => send({ method: "thread/realtime/transcript/done", params: { role, text } })
    const item = (text) => send({ method: "thread/realtime/itemAdded", params: { item: { type: "handoff_request", input_transcript: text } } })
    const words = (delta) => send({ method: "thread/realtime/transcript/delta", params: { role: "user", delta } })
    if (asked.startsWith("The user is on the line")) return
    if (asked === "early") {
      // As ChatGPT really does it: a piece of the sentence first, the rest later, and then the same words again.
      words("I need you to set"); item("I need"); words("tle that one.")
      setTimeout(() => { said("user", "I need you to settle that one."); item("settle that one") }, 200)
    } else if (asked === "slow") {
      words("Look it"); item("Look it")
      setTimeout(() => said("user", "Look it up. Quickly."), 2300)
    } else if (asked === "tool") send({ method: "item/started", params: { item: { type: "commandExecution" } } })
    else if (asked === "handover") send({ method: "thread/realtime/itemAdded", params: { item: { type: "handoff_request", input_transcript: "Fix it" } } })
    else { said("user", " Hi.Bye. "); said("assistant", `${params.role} ${params.text} ${process.env.OPENAI_API_KEY}`) }
  }
})
