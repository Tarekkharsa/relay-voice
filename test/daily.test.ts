import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import assert from "node:assert/strict"
import { mkdtempSync, readFileSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"

const file = join(mkdtempSync(join(tmpdir(), "relay-daily-")), "relay.json")
process.env.RELAY_FILE = file
const { cardOf, isDue } = await import("../src/Mornings.ts")
const { newerIn } = await import("../src/Update.ts")
const { Journal, layer } = await import("../src/Journal.ts")

test("the morning brief comes once, on the right days, and not in the afternoon", () => {
  const nine = { on: true, at: "09:00", weekends: false }
  const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute) // the 22nd is a Tuesday
  assert.equal(isDue(nine, at(22, 8, 59)), false)
  assert.equal(isDue(nine, at(22, 9)), true)
  assert.equal(isDue(nine, at(22, 11)), true) // the computer slept at nine
  assert.equal(isDue(nine, at(22, 13)), false)
  assert.equal(isDue({ ...nine, last: "2026-12-22" }, at(22, 9)), false)
  assert.equal(isDue({ ...nine, last: "2026-12-22" }, at(23, 9)), true)
  assert.equal(isDue(nine, at(26, 9)), false)
  assert.equal(isDue({ ...nine, weekends: true }, at(26, 9)), true)
  assert.equal(isDue({ ...nine, on: false }, at(22, 9)), false)
})
test("a brief is a card for half a day", () => {
  const brief = { contactId: "atlas", from: "bot" as const, kind: "brief" as const, at: "2026-12-22T09:00:00.000Z", text: "**Two** threads wait.\n\n- Login fix" }
  assert.equal(cardOf([brief], Date.parse("2026-12-22T12:00:00Z"))?.text, "Two threads wait.")
  assert.equal(cardOf([brief], Date.parse("2026-12-22T22:00:00Z")), undefined)
  assert.equal(cardOf([], 0), undefined)
})
test("only a newer version is an update", () => {
  const installer = (version: string) => `main() {\n  release=${version}\n}`
  assert.equal(newerIn(installer("v0.10.0"), "0.9.9"), "0.10.0")
  for (const version of ["v0.9.9", "v0.9.8", "v0.8.12", "v1.0.0; rm -rf /", "main"]) assert.equal(newerIn(installer(version), "0.9.9"), undefined, version)
  assert.equal(newerIn("<h1>Not found</h1>", "0.1.0"), undefined)
})
test("the activity log outlives a restart and is only for this user", () => {
  const open = <A>(body: (journal: (typeof Journal)["Service"]) => Effect.Effect<A>) => Effect.runPromise(Effect.flatMap(Journal, body).pipe(Effect.provide(layer.pipe(Layer.provide(NodeServices.layer))), Effect.scoped))
  const log = file.replace(".json", ".activity.jsonl")
  return open((journal) => Effect.gen(function*() {
    yield* journal.note("thread", "A thread failed", { about: "Login fix" })
    assert.equal(yield* journal.timed("Atlas worked", Effect.succeed(7)), 7)
  })).then(() => open((journal) => Effect.map(journal.all, (all) => {
    assert.deepEqual(all.map((e) => [e.kind, e.text, e.about, e.seconds]), [["thread", "A thread failed", "Login fix", undefined], ["work", "Atlas worked", undefined, 0]])
    assert.equal(readFileSync(log, "utf8").trim().split("\n").length, 2)
    assert.equal(statSync(log).mode & 0o777, 0o600)
  })))
})
