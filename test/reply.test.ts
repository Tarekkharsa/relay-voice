import assert from "node:assert/strict"
import { test } from "node:test"
import * as Reply from "../src/Reply.ts"

test("speech starts at the first comma, and later pieces stay long enough to sound natural", () => {
  assert.deepEqual(Reply.pieces("One thing needs a decision from you: the login work. It is waiting, because the agent asked which button, and which page, should get the new colour before it goes on with the rest."), [
    "One thing needs a decision from you:",
    "the login work.",
    "It is waiting, because the agent asked which button, and which page, should get the new colour before it goes on with the rest."
  ])
  assert.deepEqual(Reply.pieces("Sure. Version 2.5 is **ready**! 3 < 5"), ["Sure.", "Version 2.5 is ready!", "3 < 5"])
  assert.deepEqual(Reply.pieces(""), [])
})
test("an answer is split into words to say, words to show and bots to add", () => {
  const bot = { name: "Ola", role: "Finds flights", instructions: "Be kind." }
  const answer = Reply.split(`Found [three](https://x.test) flights.\n\n- One\n\n<contact>${JSON.stringify(bot)}</contact>`)
  assert.deepEqual(answer, { spoken: "Found three flights.", shown: "Found [three](https://x.test) flights.\n\n- One", bots: [bot], broken: false })
  assert.equal(Reply.split("Ok. <contact>{\"name\":1}</contact>").broken, true)
})

test("a bot can open a thread in T3 Code, and nothing else", () => {
  const address = "t3code://threads/env-1/mcp%3Aab-2"
  assert.deepEqual(Reply.split("Opened it.\n\n<open>[Fix price](t3-thread://v2/env-1/mcp:ab-2)</open>"), { shown: "Opened it.", spoken: "Opened it.", bots: [], broken: false, open: address })
  assert.equal(Reply.split("Ok. <open>https://app.t3.codes/threads/env-1/mcp%3Aab-2?prompt=x</open>").open, address)
  assert.equal(Reply.split("Ok. <open>https://evil.test/</open>").open, undefined)
})
test("a desk can end the call", () => {
  assert.deepEqual(Reply.split("Bye, talk soon!\n\n<hangup/>"), { shown: "Bye, talk soon!", spoken: "Bye, talk soon!", bots: [], broken: false, hangup: true })
})

test("text for the clipboard stays in the answer, and is never read aloud", () => {
  const answer = Reply.split("Here is the mail.\n\n<copy>\nHi Sam,\n\nthe build is **green**.\n</copy>\n\n<copy>second</copy>")
  assert.equal(answer.copy, "Hi Sam,\n\nthe build is **green**.")
  assert.deepEqual([answer.spoken, answer.shown], ["Here is the mail.", "Here is the mail.\n\nHi Sam,\n\nthe build is **green**.\n\nsecond"])
  assert.equal(Reply.split("Nothing. <copy> </copy>").copy, undefined)
})
