import assert from "node:assert/strict"
import { test } from "node:test"
import { hear } from "../src/Commands.ts"
import { firstContacts } from "../src/People.ts"

const [atlas, kit] = firstContacts as [typeof firstContacts[0], typeof firstContacts[0]]
const nora = { ...kit!, id: "n", name: "Nora Quill" }
const say = (words: string, busy = false) => hear(words, { who: atlas!, contacts: [atlas!, kit!, nora], busy, newest: nora })

test("calls move and end by voice", () => {
  assert.deepEqual(say("Call Kit"), { type: "call", contactId: "kit" })
  for (const words of ["Okay, let me talk to Nora.", "Can you call her?", "Put me through to Nora Quill please", "Let's interview Nora"]) assert.deepEqual(say(words), { type: "call", contactId: "n" }, words)
  for (const words of ["Call Atlas", "Call Bob", "Don't call Kit", "Kit is great"]) assert.equal(say(words), undefined, words)
  for (const words of ["Hang up.", "Okay, bye", "Alright, you can put down the phone", "Wait, wait. Um okay let's end this call now, then we'll see"]) assert.deepEqual(say(words), { type: "hangup" }, words)
  for (const words of ["Don't end this call", "When you end the call, email me"]) assert.equal(say(words), undefined, words)
})
test("stop reaches a desk only while it works", () => {
  for (const words of ["Stop that.", "Okay, cancel it", "Never mind"]) {
    assert.deepEqual(say(words, true), { type: "stop" }, words)
    assert.equal(say(words), undefined, words)
  }
  for (const words of ["Stop", "Don't stop that", "Cancel the meeting with Sam"]) assert.equal(say(words, true), undefined, words)
})
