import { NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import type { Contact, Saved } from "../src/Domain.ts"

process.env.RELAY_FILE = join(mkdtempSync(join(tmpdir(), "relay-bots-")), "relay.json")
const Bots = await import("../src/Bots.ts")
const BotTools = await import("../src/BotTools.ts")
const Journal = await import("../src/Journal.ts")
const Store = await import("../src/Store.ts")
const { firstContacts, upToDate } = await import("../src/People.ts")
const { folderOf, Team } = await import("../src/Team.ts")

const atlas = firstContacts[0]!
const bot = (id: string, name: string, more: Partial<Contact> = {}): Contact => ({ id, name, role: "Coach", instructions: "You help.", voice: "bf_emma", speed: 1.1, brain: "claude", ...more })
const saved = (...contacts: ReadonlyArray<Contact>): Saved => ({ contacts: [atlas, ...contacts], messages: [] })
const done = (step: ReturnType<typeof Bots.apply>) => { assert.notEqual(typeof step, "string", String(step)); return step as Exclude<typeof step, string> }

test("the main bot can change every bot, and the others only themselves, with a yes", () => {
  const nora = bot("n", "Nora"), kit = bot("kit", "Kit"), all = saved(nora, kit)
  const may = (by: Contact, wish: Parameters<typeof Bots.ruleFor>[1]) => { const rule = Bots.ruleFor(by, wish, all); return typeof rule === "string" ? rule : "no" }
  const create = { type: "create", draft: { name: "Max", role: "x", instructions: "x" } } as const
  const update = (id: string, fields: object) => ({ type: "update", id, fields }) as const
  assert.deepEqual([may(atlas, create), may(kit, create), may(nora, create)], ["ask", "ask", "no"])
  assert.deepEqual([may(atlas, update("n", { speed: 1.4 })), may(atlas, update("n", { instructions: "x" })), may(atlas, update("atlas", { name: "Max" }))], ["now", "ask", "now"])
  assert.deepEqual([may(nora, update("n", { speed: 1.4 })), may(nora, update("kit", { speed: 1.4 })), may(nora, update("atlas", { speed: 1.4 }))], ["ask", "no", "no"])
  assert.deepEqual([may(kit, update("n", { speed: 1.4 })), may(kit, update("atlas", { speed: 1.4 }))], ["ask", "no"])
  assert.deepEqual([may(atlas, { type: "delete", id: "n" }), may(atlas, { type: "delete", id: "atlas" }), may(nora, { type: "delete", id: "n" })], ["ask", "no", "no"])
})

test("a renamed bot keeps its memory, and a new one never finds the memory of another", () => {
  const nora = bot("n", "Nora", { desk: { threadId: "t", link: "", heard: "", about: "", access: "auto" } })
  const max = done(Bots.apply(saved(nora), { type: "update", id: "n", fields: { name: "Max", brain: "chatgpt" } }, "1"))
  assert.equal(folderOf(max.after!), "nora")
  assert.equal(max.after!.desk!.tools, -1, "another brain needs another thread")
  const second = done(Bots.apply(max.saved, { type: "create", draft: { name: "Nora", role: "x", instructions: "x" } }, "abcdef"))
  assert.equal(folderOf(second.after!), "nora-abcd")
  assert.match(String(Bots.apply(max.saved, { type: "create", draft: { name: " max ", role: "x", instructions: "x" } }, "2")), /already/)
})

test("a newer Relay keeps what the user chose for the main bot, and takes away a Kit nobody used", () => {
  const mine = done(Bots.apply(saved(), { type: "update", id: "atlas", fields: { name: "Max" } }, "1")).saved
  const old = { ...mine, contacts: [{ ...mine.contacts[0]!, instructions: "Old words" }, bot("kit", "Kit")] }
  assert.deepEqual(upToDate(old).contacts.map((c) => [c.name, c.instructions === atlas.instructions]), [["Max", true]])
  const used = { ...old, messages: [{ contactId: "kit", from: "you" as const, text: "Hi", at: "1" }] }
  assert.equal(upToDate(used).contacts.length, 2)
})

const run = <A, E>(body: (it: { bots: (typeof Bots.Bots)["Service"]; tools: (typeof BotTools.BotTools)["Service"]; store: (typeof Store.Store)["Service"]; journal: (typeof Journal.Journal)["Service"] }) => Effect.Effect<A, E>, retired: Array<string> = []) =>
  Effect.runPromise(Effect.gen(function*() {
    return yield* body({ bots: yield* Bots.Bots, tools: yield* BotTools.BotTools, store: yield* Store.Store, journal: yield* Journal.Journal })
  }).pipe(Effect.scoped, Effect.provide(BotTools.layer.pipe(
    Layer.provideMerge(Bots.layer),
    Layer.provide(Layer.succeed(Team, Team.of({ ready: Effect.succeed(true), busy: Effect.succeed({}), ask: () => Effect.never, project: Effect.succeed("p"), office: Effect.succeed("p"), stop: () => Effect.void, retire: (who) => Effect.sync(() => { retired.push(who.name) }), rename: () => Effect.void, letters: Effect.never }))),
    Layer.provideMerge([Store.layer, Journal.layer]),
    Layer.provide(NodeServices.layer)
  ))))

test("with the tools a bot asks, the user decides, and every change can be undone", async () => {
  const retired: Array<string> = []
  await run(({ bots, journal, store, tools }) => Effect.gen(function*() {
    const desk = (threadId: string) => ({ threadId, link: "", heard: "", about: "", access: "auto" as const })
    yield* store.modify((saved) => [undefined, { ...saved, contacts: [{ ...atlas, desk: desk("t-atlas") }, bot("n", "Nora", { desk: desk("t-nora") })], messages: [{ contactId: "n", from: "you" as const, text: "Hi", at: "1" }] }])
    const use = (thread: string, name: string, args: object = {}) =>
      Effect.map(tools.answer(thread, JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } })), (answer) => JSON.parse(answer!).result.content[0].text as string)
    const names = Effect.map(store.get, ({ contacts }) => contacts.map((c) => c.name))

    // Who asks is known from the thread, whatever the bot says.
    assert.match(yield* use("t-somebody", "bot_list"), /Only one of the user's bots/)
    assert.match(yield* use("", "bot_delete", { bot: "Nora" }), /Only one of the user's bots/)
    assert.match(yield* use("t-nora", "bot_create", { name: "Max", role: "x", instructions: "x" }), /Only Atlas can make bots/)
    assert.doesNotMatch(yield* use("t-nora", "bot_list"), /You know the user's projects/)

    assert.match(yield* use("t-atlas", "bot_create", { name: "Max", role: "Writing coach", instructions: "You write.", voice: "Emma" }), /no voice Emma.*bf_emma/s)
    assert.match(yield* use("t-atlas", "bot_create", { name: "Max", role: "Writing coach", instructions: "You write.", voice: "bf_emma" }), /Not done yet.*create Max/s)
    const [card] = yield* bots.waiting
    assert.deepEqual([card!.title, card!.text, card!.more], ["Atlas wants to create Max", "Writing coach. Emma · British woman, brisk, on Claude.", "You write."])
    assert.equal(bots.since("atlas"), undefined, "the user has not heard the question")
    // Another wish about Max replaces the first, and its old card counts no more.
    yield* use("t-atlas", "bot_create", { name: "Max", role: "Poet", instructions: "You write." })
    assert.equal(bots.cardOf(card!.id), undefined)
    assert.deepEqual(yield* names, ["Atlas", "Nora"])
    assert.equal(yield* bots.decide("atlas", true), "Done. I created Max.")
    assert.deepEqual((yield* store.get).contacts.at(-1)!.role, "Poet")
    assert.equal((yield* bots.created).name, "Max")
    assert.match(yield* bots.news("atlas"), /The user said yes, and Relay created Max/)
    assert.equal(yield* bots.news("atlas"), "")

    // At once: how a bot sounds. With a yes: when a bot changes itself.
    assert.match(yield* use("t-atlas", "bot_update", { speed: 1.3 }), /^Done: changed Atlas/)
    assert.match(yield* use("t-atlas", "bot_update", { speed: 3 }), /from 0.7 to 1.6/)
    assert.match(yield* use("t-nora", "bot_update", { bot: "Atlas", speed: 1.3 }), /only yourself/)
    assert.match(yield* use("t-nora", "bot_update", { name: "Nina" }), /Not done yet/)
    assert.deepEqual((yield* bots.waiting).map(({ text, title }) => [title, text]), [["Nora wants to make a change", "Name “Nina”."]])
    assert.equal(yield* bots.decide("n", false), "Okay, I will not do that.")

    yield* use("t-atlas", "bot_delete", { bot: "nora" })
    yield* bots.decide("atlas", true)
    assert.deepEqual([yield* names, retired, (yield* store.get).messages.length], [["Atlas", "Max"], ["Nora"], 0])
    assert.match(yield* use("t-atlas", "bot_undo"), /Not done yet.*bring back Nora/s)
    yield* bots.decide("atlas", true)
    const nora = (yield* store.get).contacts.find((c) => c.name === "Nora")!
    assert.deepEqual([nora.desk!.threadId, (yield* store.get).messages.length], ["t-nora", 1])

    // The log knows each change, and an older one waits until the newer one about the same bot is gone.
    const log = (yield* journal.all).filter(({ kind }) => kind === "bot")
    assert.deepEqual(log.map(({ text }) => text), ["Atlas created Max", "Atlas changed Atlas", "Atlas deleted Nora", "Atlas brought back Nora (undo)"])
    const speed = log[1]!.change!
    yield* bots.make({ type: "update", id: "atlas", fields: { speed: 0.8 } })
    assert.match((yield* Effect.flip(bots.make({ type: "undo", id: speed }))).message, /Undo the newer change first/)
    yield* bots.make({ type: "undo", id: (yield* bots.undoable)[0]!.id })
    yield* bots.make({ type: "undo", id: log[0]!.change! })
    assert.deepEqual(yield* names, ["Atlas", "Nora"])
  }), retired)
})
