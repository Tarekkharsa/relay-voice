/**
 * The only place where a bot is made, changed or deleted, whoever wants it: the user, Atlas or another bot. It holds the
 * rules about who may do what, waits for the user's yes, writes the activity log, and can take a change back.
 */
import { Context, DateTime, Effect, Layer, Queue, Schema } from "effect"
import type { BrainId, Change, Contact, ContactDraft, Need, Saved } from "./Domain.ts"
import { Journal } from "./Journal.ts"
import { chief, mayManage } from "./People.ts"
import { Store, type StoreError } from "./Store.ts"
import { folderOf, Team } from "./Team.ts"
import { paceOf, pickSpeed, pickVoice, voices } from "./Voices.ts"

export class BotError extends Schema.TaggedError<BotError>()("BotError", { message: Schema.String }) {}

export type Wish =
  | { readonly type: "create"; readonly draft: ContactDraft }
  | { readonly type: "update"; readonly id: string; readonly fields: Fields }
  | { readonly type: "delete"; readonly id: string }
  | { readonly type: "undo"; readonly id: string }
export type Fields = Partial<Pick<Contact, "name" | "role" | "instructions" | "voice" | "speed" | "brain">>

export class Bots extends Context.Service<Bots, {
  /** Whether this bot may change others. */
  readonly manages: (by: Contact) => boolean
  /** What a bot wants. It happens at once, or it waits for the user's yes. The text tells the bot which. */
  readonly ask: (by: Contact, wish: Wish) => Effect.Effect<string, BotError | StoreError>
  /** What the user does in the settings. That is a yes already. */
  readonly make: (wish: Wish) => Effect.Effect<Contact, BotError | StoreError>
  /** What waits for a yes, as cards. */
  readonly waiting: Effect.Effect<ReadonlyArray<Need>>
  /** The bot has told the user what it wants. Only after that can the user's "yes" be about it. */
  readonly told: (id: string) => Effect.Effect<void>
  /** When that was. Nothing when this bot waits for no yes, and never when it has talked about something else since. */
  readonly since: (id: string) => number | undefined
  /** The user's yes or no to what this bot wants. The text says what happened, for the user. */
  readonly decide: (id: string, yes: boolean) => Effect.Effect<string>
  /** Which bot a card is from. Nothing when the bot wants something else by now, so nobody agrees to what they did not see. */
  readonly cardOf: (id: string) => string | undefined
  /** What happened since the bot's last task, for the bot. */
  readonly news: (id: string) => Effect.Effect<string>
  /** A new bot, which has no thread yet. */
  readonly created: Effect.Effect<Contact>
  /** The changes that can be taken back now, the newest first. */
  readonly undoable: Effect.Effect<ReadonlyArray<Change>>
}>()("relay/Bots") {}

const remembered = 30
const names = ["name", "role", "instructions", "voice", "speed", "brain"] as const
const same = (a: Contact, b: Contact) => names.every((name) => a[name] === b[name])
const find = (saved: Saved, id: string) => saved.contacts.find((c) => c.id === id)
const isCalled = (name: string) => (c: Contact) => c.name.toLowerCase() === name.trim().toLowerCase()

/** What a bot wrote about a bot, checked. The message tells the bot what to do better. Pure. */
const problem = ({ instructions, name, role, speed, voice }: Fields): string | undefined =>
  name !== undefined && (name === "" || name.length > 40 || /[<>\n]/.test(name)) ? "A name has 1 to 40 letters, on one line."
    : role !== undefined && (role === "" || role.length > 80 || /[<>\n]/.test(role)) ? "A role has 1 to 80 letters, on one line."
    : instructions !== undefined && (instructions === "" || instructions.length > 8000) ? "Instructions have 1 to 8000 letters."
    : voice !== undefined && !voices.some(({ id }) => id === voice) ? `There is no voice ${voice}. The voices are: ${voices.map(({ id, label }) => `${id} (${label})`).join(", ")}.`
    : speed !== undefined && pickSpeed(speed) !== speed ? "The speed is from 0.7 to 1.6."
    : undefined
export const read = <A extends Fields>(wanted: A): Effect.Effect<A, BotError> => {
  const tidy = { ...wanted }
  for (const name of ["name", "role", "instructions"] as const) if (tidy[name] !== undefined) Object.assign(tidy, { [name]: tidy[name].trim() })
  const message = problem(tidy)
  return message === undefined ? Effect.succeed(tidy) : Effect.fail(new BotError({ message }))
}

/** "now", "ask" the user first, or why not. Pure. */
export const ruleFor = (by: Contact, wish: Wish, saved: Saved): "now" | "ask" | { readonly no: string } => {
  const boss = find(saved, chief)?.name ?? "Atlas"
  if (wish.type === "undo") {
    const change = saved.changes?.find(({ id }) => id === wish.id)
    if (change === undefined) return { no: "There is no such change to undo." }
    const { after, before } = change
    // Taking it back is a change too, with the same rules.
    if (before === undefined) return after === undefined ? { no: "There is nothing to undo." } : ruleFor(by, { type: "delete", id: after.id }, saved)
    if (after === undefined) return mayManage(by) ? "ask" : { no: `Only ${boss} can bring a bot back.` }
    return ruleFor(by, { type: "update", id: after.id, fields: before.instructions === after.instructions ? { name: before.name } : { instructions: before.instructions } }, saved)
  }
  if (wish.type === "create") return mayManage(by) ? "ask" : { no: `Only ${boss} can make bots.` }
  if (wish.type === "delete" && wish.id === chief) return { no: `${boss} cannot be deleted, because one bot has to stay. It can get another name.` }
  if (by.id === chief) return wish.type === "delete" || wish.fields.instructions !== undefined ? "ask" : "now"
  if (wish.type === "delete") return mayManage(by) ? "ask" : { no: `Only ${boss} can delete bots.` }
  if (wish.id === by.id || (mayManage(by) && wish.id !== chief)) return "ask"
  return { no: `You can change only yourself. ${boss} can change other bots.` }
}

/** The same bot with other settings. Its folder keeps its first name, because its memory is there. */
const changed = (bot: Contact, fields: Fields): Contact => {
  const next = { ...bot, ...fields }
  return {
    ...next,
    ...(next.name === bot.name ? {} : { folder: folderOf(bot) }),
    // Another brain needs another thread. This number never fits, so the bot moves with its next task.
    ...(next.brain === bot.brain || bot.desk === undefined ? {} : { desk: { ...bot.desk, tools: -1 } }),
    ...(bot.id !== chief ? {} : { own: [...new Set([...(bot.own ?? []), ...(["name", "role", "instructions"] as const).filter((name) => next[name] !== bot[name])])] })
  }
}

type Step = { readonly saved: Saved; readonly before?: Contact; readonly after?: Contact; readonly messages?: Change["messages"] }
/** What the saved file looks like after a change, or why it cannot be made. Pure. */
export const apply = (saved: Saved, wish: Wish, id: string): Step | string => {
  const put = (after: Contact) => ({ ...saved, contacts: saved.contacts.map((c) => c.id === after.id ? after : c) })
  const without = (before: Contact): Step => ({
    before,
    messages: saved.messages.filter((m) => m.contactId === before.id),
    saved: { ...saved, contacts: saved.contacts.filter((c) => c !== before), messages: saved.messages.filter((m) => m.contactId !== before.id) }
  })
  const gone = "That bot no longer exists."
  const taken = (name: string, except?: string) => saved.contacts.some((c) => c.id !== except && isCalled(name)(c)) ? `There is a bot named ${name} already. Take another name.` : undefined
  if (wish.type === "create") {
    const { brain, instructions, name, role, speed, voice } = wish.draft
    const no = taken(name)
    if (no !== undefined) return no
    const plain: Contact = { id, name, role, instructions, voice: pickVoice(voice), speed: pickSpeed(speed), brain: brain ?? "claude" }
    // A new bot never finds the memory of an old one with the same name.
    const used = [...saved.contacts, ...(saved.changes ?? []).flatMap(({ after, before }) => [after, before])].some((c) => c !== undefined && folderOf(c) === folderOf(plain))
    const after = used ? { ...plain, folder: `${folderOf(plain)}-${id.slice(0, 4)}` } : plain
    return { after, saved: { ...saved, contacts: [...saved.contacts, after] } }
  }
  if (wish.type === "update") {
    const before = find(saved, wish.id)
    if (before === undefined) return gone
    const no = wish.fields.name === undefined ? undefined : taken(wish.fields.name, before.id)
    if (no !== undefined) return no
    const after = changed(before, wish.fields)
    return same(before, after) ? "That is how it is already." : { before, after, saved: put(after) }
  }
  if (wish.type === "delete") {
    const before = find(saved, wish.id)
    return before === undefined ? gone : before.id === chief ? "The main bot has to stay." : without(before)
  }
  const change = saved.changes?.find((c) => c.id === wish.id)
  if (change === undefined) return "There is no such change to undo."
  const { after, before } = change
  if (after === undefined) {
    if (before === undefined || find(saved, before.id) !== undefined) return "That bot is back already."
    const no = taken(before.name)
    if (no !== undefined) return no
    const messages = [...saved.messages, ...(change.messages ?? [])].sort((a, b) => a.at.localeCompare(b.at))
    return { after: before, saved: { ...saved, contacts: [...saved.contacts, before], messages } }
  }
  const now = find(saved, after.id)
  if (now === undefined) return gone
  if (!same(now, after)) return `${now.name} was changed again after that. Undo the newer change first.`
  if (before === undefined) return without(now)
  const no = taken(before.name, before.id)
  if (no !== undefined) return no
  const back = changed(now, Object.fromEntries(names.map((name) => [name, before[name]])) as Fields)
  return { before: now, after: back, saved: put(back) }
}

const quoted = (text: string) => `“${text}”`
const voiceOf = (id: string) => voices.find((v) => v.id === id)?.label ?? id
const brains: Record<BrainId, string> = { claude: "Claude", chatgpt: "ChatGPT" }
const told: Record<(typeof names)[number], (bot: Contact) => string> = {
  name: (bot) => `name ${quoted(bot.name)}`, role: (bot) => `role ${quoted(bot.role)}`, instructions: () => "new instructions",
  voice: (bot) => `voice ${voiceOf(bot.voice)}`, speed: (bot) => `speed ${bot.speed}× (${paceOf(bot.speed).label.toLowerCase()})`, brain: (bot) => `runs on ${brains[bot.brain]}`
}
/** What a change does, in words: "delete Nora". Pure. */
export const say = ({ after, before }: Pick<Step, "after" | "before">, undoes: boolean): string =>
  before === undefined ? `${undoes ? "bring back" : "create"} ${after!.name}`
    : after === undefined ? `delete ${before.name}`
    : `change ${before.name}`
const details = ({ after, before }: Pick<Step, "after" | "before">): string =>
  after === undefined ? `${before!.role}. You can undo this later.`
    : before === undefined ? `${after.role}. ${voiceOf(after.voice)}, ${paceOf(after.speed).label.toLowerCase()}, on ${brains[after.brain]}.`
    : `${names.filter((name) => after[name] !== before[name]).map((name) => told[name](after)).join(", ")}.`.replace(/^./, (first) => first.toUpperCase())
const did: Record<string, string> = { create: "created", change: "changed", delete: "deleted", "bring back": "brought back" }
const past = (words: string) => words.replace(/^(create|change|delete|bring back)/, (verb) => did[verb]!)
const listed = (parts: ReadonlyArray<string>) => parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`

interface Asked {
  readonly wish: Wish
  /** What it is about: only the newest wish about one bot counts. */
  readonly about: string
  readonly words: string
  readonly details: string
  readonly more: string
}
interface Waiting {
  readonly by: Contact
  readonly wishes: ReadonlyArray<Asked>
  readonly at: string
  readonly told?: number
  /** Another one each time the bot wants something else. */
  readonly card: string
}

const make = Effect.gen(function*() {
  const store = yield* Store
  const team = yield* Team
  const journal = yield* Journal
  const created = yield* Queue.unbounded<Contact>()
  /** Only in memory. After a restart, the user just asks again. */
  const waits = new Map<string, Waiting>()
  const newsFor = new Map<string, Array<string>>()
  const tell = (id: string, text: string) => { newsFor.set(id, [...(newsFor.get(id) ?? []), text].slice(-10)) }
  const newId = Effect.sync(() => crypto.randomUUID())
  const now = Effect.map(DateTime.now, DateTime.formatIso)

  const run = Effect.fn("Bots.run")(function*(by: string, wish: Wish) {
    const id = yield* newId
    const step = yield* store.modify<Step | string>((saved) => {
      const step = apply(saved, wish, id)
      if (typeof step === "string") return [step, saved]
      const { after, before, messages } = step
      // An undone change is gone from the list, and the undo stands there instead.
      const changes = [...(saved.changes ?? []).filter((c) => wish.type !== "undo" || c.id !== wish.id), { id, ...(before && { before }), ...(after && { after }), ...(messages && { messages }) }].slice(-remembered)
      return [step, { ...step.saved, changes }]
    })
    if (typeof step === "string") return yield* new BotError({ message: step })
    const { after, before } = step, words = past(say(step, wish.type === "undo"))
    yield* journal.note("bot", `${by} ${words}${wish.type === "undo" ? " (undo)" : ""}`, { about: details(step), change: id })
    if (after === undefined) yield* team.retire(before!)
    else if (before === undefined && after.desk === undefined) yield* Queue.offer(created, after)
    else if (before !== undefined && before.name !== after.name) yield* team.rename(after)
    return { words, bot: (after ?? before)! }
  })

  return Bots.of({
    manages: mayManage,
    ask: Effect.fn("Bots.ask")(function*(by, wish) {
      const saved = yield* store.get, rule = ruleFor(by, wish, saved)
      if (typeof rule === "object") return yield* new BotError({ message: rule.no })
      if (rule === "now") {
        const { words } = yield* run(by.name, wish)
        return `Done: ${words}. It counts from now on.`
      }
      const step = apply(saved, wish, yield* newId)
      if (typeof step === "string") return yield* new BotError({ message: step })
      const words = say(step, wish.type === "undo"), about = (step.before ?? step.after!).name.toLowerCase()
      const asked = { wish, about, words, details: details(step), more: step.after !== undefined && step.after.instructions !== step.before?.instructions ? step.after.instructions : "" }
      const before = waits.get(by.id)
      waits.set(by.id, { by, at: yield* now, card: `bots:${yield* newId}`, wishes: [...(before?.wishes ?? []).filter((w) => w.about !== about), asked].slice(-10) })
      return `Not done yet. Relay shows the user a card: ${words}. ${asked.details} End your answer now with one short question about it, such as "Shall I ${words}?" Relay does it by itself when the user says yes or presses Yes. Do not call this again for the same thing, and never say it is done.`
    }),
    make: (wish) => Effect.map(run("You", wish), ({ bot }) => bot),
    waiting: Effect.sync(() => [...waits.values()].map(({ at, by, card, wishes }): Need => ({
      id: card,
      kind: "change",
      title: `${by.name} wants to ${wishes.length > 1 ? `make ${wishes.length} changes` : wishes[0]!.words === `change ${by.name}` ? "make a change" : wishes[0]!.words}`,
      text: wishes.map((w) => wishes.length === 1 ? w.details : `${w.words.replace(/^./, (first) => first.toUpperCase())}: ${w.details}`).join("\n"),
      ...(wishes.some((w) => w.more !== "") ? { more: wishes.filter((w) => w.more !== "").map((w) => wishes.length === 1 ? w.more : `${w.about.replace(/^./, (first) => first.toUpperCase())}: ${w.more}`).join("\n\n") } : {}),
      questions: [{ id: "yes", question: `Shall ${by.name} ${listed(wishes.map((w) => w.words))}?`, options: [{ label: "Yes", value: "yes" }, { label: "No", value: "no" }], several: false }],
      threadId: "", locked: false, at
    }))),
    told: (id) => Effect.sync(() => {
      const it = waits.get(id)
      // Another answer came after its question. The card stays, but a "yes" is about something else now.
      if (it !== undefined) waits.set(id, { ...it, told: it.told === undefined ? Date.now() : Infinity })
    }),
    since: (id) => waits.get(id)?.told,
    decide: Effect.fn("Bots.decide")(function*(id, yes) {
      const it = waits.get(id)
      waits.delete(id)
      if (it === undefined) return "That was decided already."
      if (!yes) {
        tell(id, `The user said no to this: ${listed(it.wishes.map((w) => w.words))}.`)
        return "Okay, I will not do that."
      }
      const done: Array<string> = [], failed: Array<string> = []
      for (const { wish, words } of it.wishes) {
        yield* run(it.by.name, wish).pipe(
          Effect.match({ onSuccess: (result) => { done.push(result.words) }, onFailure: ({ message }) => { failed.push(`I could not ${words}. ${message}`) } })
        )
      }
      if (done.length > 0) tell(id, `The user said yes, and Relay ${listed(done)}.`)
      for (const text of failed) tell(id, text)
      return [done.length === 0 ? "" : `Done. I ${listed(done)}.`, ...failed].filter((text) => text !== "").join(" ")
    }),
    cardOf: (id) => [...waits.entries()].find(([, { card }]) => card === id)?.[0],
    news: (id) => Effect.sync(() => {
      const texts = newsFor.get(id) ?? []
      newsFor.delete(id)
      return texts.join("\n")
    }),
    created: Queue.take(created),
    undoable: Effect.map(store.get, (saved) => (saved.changes ?? []).filter(({ id }) => typeof apply(saved, { type: "undo", id }, id) !== "string").toReversed())
  })
})

export const layer = Layer.effect(Bots, make)
