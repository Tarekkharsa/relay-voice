import assert from "node:assert/strict"
import { test } from "node:test"
import { hear, isSmall } from "../src/Commands.ts"
import { firstContacts } from "../src/People.ts"

const [atlas, kit] = firstContacts as [typeof firstContacts[0], typeof firstContacts[0]]
const nora = { ...kit!, id: "n", name: "Nora Quill" }
const say = (words: string, busy = false) => hear(words, { who: atlas!, contacts: [atlas!, kit!, nora], busy, newest: nora })

test("calls move and end by voice", () => {
  assert.deepEqual(say("Call Kit"), { type: "call", contactId: "kit" })
  for (const words of ["Okay, let me talk to Nora.", "Can you call her?", "Put me through to Nora Quill please", "Let's interview Nora"]) assert.deepEqual(say(words), { type: "call", contactId: "n" }, words)
  for (const words of ["Call Atlas", "Call Bob", "Don't call Kit", "Kit is great"]) assert.equal(say(words), undefined, words)
  for (const words of ["Hang up.", "Okay, bye", "Alright, you can put down the phone", "Wait, wait. Um okay let's end this call now, then we'll see",
    "Okay, thank you. You can close this call. I will come back to you later", "Can you close the call?", "Please drop the call now", "Never mind, leave the call", "Okay hang up now", "Could you end the call for me please", "Close this call because I have to go".replace(" because", ", because"), "I want you to stop this call"]) assert.deepEqual(say(words), { type: "hangup" }, words)
  for (const words of ["Don't end this call", "When you end the call, email me", "Close the call thread", "Why can you not end the call", "How do I close this call", "Close this call and open a thread", "Drop the call button"]) assert.equal(say(words), undefined, words)
})
test("stop reaches a desk only while it works", () => {
  for (const words of ["Stop that.", "Okay, cancel it", "Never mind"]) {
    assert.deepEqual(say(words, true), { type: "stop" }, words)
    assert.equal(say(words), undefined, words)
  }
  for (const words of ["Stop", "Don't stop that", "Cancel the meeting with Sam"]) assert.equal(say(words, true), undefined, words)
})
test("small words ask for nothing", () => {
  for (const words of ["Okay.", "Mm-hmm", "Yes, thank you", "Hurry up", ""]) assert.ok(isSmall(words), words)
  for (const words of ["Yes, settle it", "Okay do that", "Stop that"]) assert.equal(isSmall(words), false, words)
})
