/**
 * The tools with which Relay's bots manage bots. T3 Code gives them only to threads in Relay's own project, and tells
 * which thread asks (see BotDoor.ts). So Relay knows the bot without believing what it says. Bots.ts decides the rest.
 */
import { Context, Effect, Layer, Option, Schema } from "effect"
import { Bots, BotError, type Fields, read, say } from "./Bots.ts"
import { BrainId, type Contact, ContactDraft } from "./Domain.ts"
import * as Mcp from "./Mcp.ts"
import { Store } from "./Store.ts"
import { paceOf, voices } from "./Voices.ts"

export class BotTools extends Context.Service<BotTools, {
  /** One message from the bot whose desk is this thread, and its answer. */
  readonly answer: (threadId: string, message: string) => Effect.Effect<string | undefined>
}>()("relay/BotTools") {}

const text = (description: string) => ({ type: "string", description })
const fields = {
  name: text("What the user calls the bot. At most 40 letters."),
  role: text("Two to five words, such as “Writing coach”."),
  instructions: text("Four to eight sentences to the bot, starting with “You”. They replace the old ones completely, so read those first with bot_list."),
  voice: { type: "string", enum: voices.map(({ id }) => id), description: voices.map(({ id, label }) => `${id}: ${label}`).join(". ") },
  speed: { type: "number", minimum: 0.7, maximum: 1.6, description: "How fast it talks. 1.1 is normal. One step faster is 0.2 more." },
  brain: { type: "string", enum: ["claude", "chatgpt"], description: "What it thinks with. It counts from its next task." }
}
const which = text("The bot's name. Leave it out for yourself.")
const tool = (name: string, title: string, description: string, properties: object, required: ReadonlyArray<string> = [], annotations: object = {}) =>
  ({ name, title, description, inputSchema: { type: "object", properties, required, additionalProperties: false }, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, ...annotations } })
const asks = "Relay asks the user first."
const tools = [
  tool("bot_list", "List the bots", "The user's bots with their settings, and the last changes that can be undone. Your own instructions are in it too.", {}, [], { readOnlyHint: true }),
  tool("bot_create", "Create a bot", `Make a new bot that the user can call. ${asks}`, fields, ["name", "role", "instructions"]),
  tool("bot_update", "Change a bot", "Change a bot, or yourself. Give only what changes. Name, role, voice, speed and brain can change at once. For new instructions, Relay asks the user first.",
    { bot: which, ...fields, name: text("The new name.") }),
  tool("bot_delete", "Delete a bot", `Delete a bot. ${asks} It can be undone.`, { bot: text("The bot's name.") }, ["bot"], { destructiveHint: true }),
  tool("bot_undo", "Undo a change", "Take back a change of a bot: the last one, or the one with this id from bot_list.", { change: text("The id of the change.") })
]

const Changes = Schema.Struct({
  name: Schema.optionalKey(Schema.String), role: Schema.optionalKey(Schema.String), instructions: Schema.optionalKey(Schema.String),
  voice: Schema.optionalKey(Schema.String), speed: Schema.optionalKey(Schema.Number), brain: Schema.optionalKey(BrainId)
})

export const layer = Layer.effect(BotTools, Effect.gen(function*() {
  const bots = yield* Bots
  const store = yield* Store

  const call = Effect.fnUntraced(function*(by: Contact, name: string, args: Readonly<Record<string, unknown>>) {
    const { contacts } = yield* store.get
    const input = <A>(schema: Schema.ConstraintDecoder<A>) => Effect.mapError(Schema.decodeUnknownEffect(schema)(args), () => new BotError({ message: "Relay could not read that. Look at the inputs of this tool again." }))
    const named = (wanted: unknown) => {
      const found = typeof wanted !== "string" || wanted.trim() === "" ? by : contacts.find((c) => c.name.toLowerCase() === wanted.trim().toLowerCase())
      return found === undefined ? Effect.fail(new BotError({ message: `There is no bot named ${wanted}. There are: ${contacts.map((c) => c.name).join(", ")}.` })) : Effect.succeed(found)
    }
    if (name === "bot_list") {
      const changes = yield* bots.undoable
      return JSON.stringify({
        // Only the main bot changes others, so nobody else needs to read how they are made.
        bots: contacts.map((c) => ({
          name: c.name, role: c.role, voice: c.voice, speed: c.speed, pace: paceOf(c.speed).label, brain: c.brain, ...(c.id === by.id ? { you: true } : {}),
          ...(c.id === by.id || bots.manages(by) ? { instructions: c.instructions } : {})
        })),
        changes: changes.slice(0, 10).map((change) => ({ id: change.id, did: say(change, false) }))
      }, null, 1)
    }
    if (name === "bot_create") return yield* bots.ask(by, { type: "create", draft: yield* Effect.flatMap(input(ContactDraft), read) })
    if (name === "bot_update") {
      const fields: Fields = yield* Effect.flatMap(input(Changes), read)
      if (Object.keys(fields).length === 0) return yield* new BotError({ message: "Say what changes: name, role, instructions, voice, speed or brain." })
      return yield* bots.ask(by, { type: "update", id: (yield* named(args.bot)).id, fields })
    }
    if (name === "bot_delete") return yield* bots.ask(by, { type: "delete", id: (yield* named(args.bot)).id })
    const id = typeof args.change === "string" ? args.change : Option.getOrUndefined(Option.fromNullishOr((yield* bots.undoable)[0]?.id))
    return id === undefined ? yield* new BotError({ message: "There is nothing to undo." }) : yield* bots.ask(by, { type: "undo", id })
  }, Effect.match({ onSuccess: (text) => Mcp.words(text), onFailure: ({ message }) => Mcp.words(message, true) }))

  return BotTools.of({
    answer: (threadId, message) => Mcp.answer(message, {
      instructions: "Make, change and delete the user's Relay bots, and change yourself, such as your name, voice or speed. Only when the user asks for it.",
      tools,
      call: (name, args) => Effect.flatMap(store.get, ({ contacts }) => {
        const by = contacts.find(({ desk }) => threadId !== "" && desk?.threadId === threadId)
        // Such as a helper that a bot started, or a thread the user made in the same project.
        return by === undefined ? Effect.succeed(Mcp.words("Only one of the user's bots can use this, from its own thread.", true)) : call(by, name, args)
      })
    })
  })
}))
