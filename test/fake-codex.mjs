#!/usr/bin/env node
// Speaks just enough of the Codex app-server protocol to misbehave on request.
import { createInterface } from "node:readline"
let account = process.env.FAKE_ACCOUNT ? { type: process.env.FAKE_ACCOUNT, email: "me@example.com", planType: "plus" } : null
const send = (value) => console.log(JSON.stringify(value))
createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line)
  if (method === "initialize") send({ id, result: {} })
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
    if (asked === "tool") send({ method: "item/started", params: { item: { type: "commandExecution" } } })
    else if (asked === "handover") send({ method: "thread/realtime/itemAdded", params: { item: { type: "handoff_request", input_transcript: "Fix it" } } })
    else { said("user", " Hi.Bye. "); said("assistant", `${params.role} ${params.text} ${process.env.OPENAI_API_KEY}`) }
  }
})
