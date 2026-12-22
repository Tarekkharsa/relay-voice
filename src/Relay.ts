/** The core: bots and calls. It knows no vendor names beyond the two brain ids. */
import { Clock, Context, DateTime, Deferred, Effect, Layer, Option, Queue, Ref, Schema, Stream } from "effect"
import { BotError, Bots, read } from "./Bots.ts"
import { type Call, Calls } from "./Calls.ts"
import { type Command, hear, isSmall } from "./Commands.ts"
import { config } from "./Config.ts"
import type { CallEvent, Contact, Message, Need, Saved, TurnEvent } from "./Domain.ts"
import { Ears } from "./Ears.ts"
import { Journal } from "./Journal.ts"
import { Needs } from "./Needs.ts"
import { aloud, callPrompt, chief, deskHistory, deskPrompt, mayManage, quote, waitingList } from "./People.ts"
import * as Reply from "./Reply.ts"
import { Store, type StoreError } from "./Store.ts"
import type { T3Error } from "./T3.ts"
import { Team } from "./Team.ts"
import { Voice } from "./Voice.ts"
import { paceOf, pickSpeed, pickVoice } from "./Voices.ts"

export class RelayError extends Schema.TaggedError<RelayError>()("RelayError", { message: Schema.String }) {}

export type Said = { readonly audio: Uint8Array } | { readonly text: string }

/** A Call button somebody asked for in a T3 Code thread. */
export interface Invitation {
  readonly id: string
  readonly who: Contact
}

export class Relay extends Context.Service<Relay, {
  readonly saved: Effect.Effect<Saved>
  /** What each busy bot is doing right now, by contact id. */
  readonly busy: Effect.Effect<Readonly<Record<string, string>>>
  readonly stop: (contactId: string) => Effect.Effect<void, RelayError>
  /** One exchange, maybe about a thread that waits. Interrupting it silences the bot; its work goes on. */
  readonly turn: (contactId: string, said: Said, about?: string) => Stream.Stream<TurnEvent>
  /**
   * A live phone call. The first event answers the browser's offer. Interrupting it hangs up. `about` is an invitation
   * or a thread that waits for the user.
   */
  readonly call: (contactId: string, offer: string, about?: string) => Stream.Stream<CallEvent>
  /** Keep what a T3 Code thread is about, so the bot knows it when the user presses Call there. */
  readonly invited: (id: string) => Effect.Effect<boolean>
  readonly invite: (name: string, about: string) => Effect.Effect<Invitation, RelayError>
  readonly change: (contactId: string, change: Partial<Pick<Contact, "voice" | "speed">>) => Effect.Effect<Contact, RelayError | StoreError>
  readonly remove: (contactId: string) => Effect.Effect<void, RelayError | StoreError>
  /** Yes or no to the card of a bot that wants to change something. The answer says what happened. */
  readonly decide: (card: string, yes: boolean) => Effect.Effect<string, RelayError | StoreError>
  /** Atlas writes the morning brief. False when Atlas is busy, so it has to be asked again later. */
  readonly brief: Effect.Effect<boolean, RelayError | T3Error | StoreError>
}>()("relay/Relay") {}

const remembered = 30
const letters = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "")
const now = Effect.map(DateTime.now, DateTime.formatIso)
const newId = Effect.sync(() => crypto.randomUUID())
const refused = <A, E>(work: Effect.Effect<A, BotError | E>) => Effect.mapError(work, (error) => error instanceof BotError ? new RelayError({ message: error.message }) : error)
const gone = new RelayError({ message: "That bot no longer exists." })
const notConnected = new RelayError({ message: "Connect T3 Code first. That is where the bots work." })

/** The rest of an answer, so the voice can explain a result without asking the desk again. */
const moreOf = ({ shown }: Reply.Answer) => quote(shown.split(/\n\s*\n/).slice(1).join("\n").slice(0, 1500))

/** What a page does besides showing the answer. */
const doings = ({ copy, open }: Reply.Answer) => [
  ...(open === undefined ? [] : [{ type: "open" as const, address: open }]),
  ...(copy === undefined ? [] : [{ type: "copy" as const, text: copy }])
]

const briefing = `Make the user's morning brief now. They hear the first paragraph and read the rest.
- First paragraph: at most three short sentences. What needs a decision first, then what is new, then the next meeting if you know it.
- Then short lists, only with something in them: threads that wait for the user or failed, on every computer; what finished since yesterday; messages in chat and mail that wait for an answer; today's meetings.
- Use only the apps you can reach. Leave out the others without a word about them.
- Only look. Send, answer, change and start nothing, and ask no question.`

const needed: Record<Need["kind"], string> = { question: "asked you something", approval: "needs your OK", failed: "failed", done: "is done", brief: "", change: "" }

/** The one live call, if there is one. */
interface Line {
  readonly who: Contact
  readonly say: Call["say"]
  readonly note: Call["note"]
  /** The user typed something during the call. */
  readonly typed: (text: string) => Effect.Effect<void>
  readonly show: (answer: Reply.Answer) => Effect.Effect<void>
  /** Ends the call, and says why. */
  readonly over: Deferred.Deferred<string>
}

const make = Effect.gen(function*() {
  const ears = yield* Ears
  const voice = yield* Voice
  const calls = yield* Calls
  const store = yield* Store
  const team = yield* Team
  const needs = yield* Needs
  const journal = yield* Journal
  const bots = yield* Bots
  const life = yield* Effect.scope
  const line = yield* Ref.make<Line | undefined>(undefined)
  const invitations = new Map<string, string>()

  const contact = Effect.fnUntraced(function*(id: string) {
    return (yield* store.get).contacts.find((c) => c.id === id) ?? (yield* gone)
  })
  const remember = Effect.fnUntraced(function*(contactId: string, from: "you" | "bot", text: string, kind?: Message["kind"]) {
    if (text === "") return
    const at = yield* now
    yield* store.modify((saved) => [undefined, { ...saved, messages: [...saved.messages, { contactId, from, text, at, ...(kind === undefined ? {} : { kind }) }].slice(-600) }])
  })

  // ------------------------------------------------------------------------------------- desks in T3 Code
  /** Give the work to the bot's desk. Nothing comes back when it joined work that was already going on. */
  const askDesk = Effect.fnUntraced(function*(who: Contact, text: string, looking?: string): Effect.fn.Return<Reply.Answer | undefined, T3Error | StoreError | RelayError> {
    if (!(yield* team.ready)) return yield* notConnected
    const history = (yield* store.get).messages.filter((m) => m.contactId === who.id).slice(-remembered)
    const waiting = yield* needs.all, news = yield* bots.news(who.id)
    const main = (yield* contact(chief)).name
    const answer = yield* journal.timed(`${who.name} worked`, team.ask(who, { about: deskPrompt(who, main), before: deskHistory(who, history) }, [
      waiting.length === 0 ? "" : `<waiting>\n${waitingList(waiting, looking)}\n</waiting>\n\n`,
      news === "" ? "" : `<news>\n${quote(news)}\n</news>\n\n`,
      text
    ].join("")))
    return answer === undefined ? undefined : Reply.split(answer)
  })
  const welcome = (who: Contact) =>
    askDesk(who, "You were just created. Introduce yourself to the user in one or two short sentences, in character. Do nothing else.").pipe(
      Effect.flatMap((answer) => answer === undefined ? Effect.void : remember(who.id, "bot", answer.shown, "work")),
      Effect.catch((error) => Effect.logWarning(`${who.name} could not get a desk: ${error.message}`))
    )
  yield* bots.created.pipe(Effect.flatMap((who) => Effect.forkIn(welcome(who), life)), Effect.forever, Effect.forkScoped)
  /** Keep a desk's answer, and say in one line what the user should hear. */
  const receive = Effect.fnUntraced(function*(who: Contact, answer: Reply.Answer, kind: Message["kind"] = "work") {
    const news = answer.spoken === "" ? [] : [answer.spoken]
    if (mayManage(who)) {
      // A bot without the tools writes the new bot in its answer. It waits for the same yes.
      for (const draft of answer.bots) {
        const old = (yield* store.get).contacts.find((c) => c.name.toLowerCase() === draft.name.trim().toLowerCase())
        yield* Effect.flatMap(read(draft), (draft) => bots.ask(who, old === undefined ? { type: "create", draft } : { type: "update", id: old.id, fields: draft })).pipe(
          Effect.catchTag("BotError", ({ message }) => Effect.sync(() => { news.push(message) }))
        )
      }
      if (answer.broken) news.push("One bot could not be read. Ask me to try again.")
    }
    yield* remember(who.id, "bot", answer.shown === "" ? news.join(" ") : answer.shown, kind)
    // Now the user knows what the bot wants, so their next "yes" can be about it.
    yield* bots.told(who.id)
    return news.join(" ")
  })
  /** The user said yes or no to what a bot wants, on its card or in words. */
  const decide = Effect.fnUntraced(function*(who: Contact, yes: boolean) {
    const text = yield* bots.decide(who.id, yes)
    yield* remember(who.id, "bot", text)
    return text
  })
  // Answers that nobody was waiting for: long work, helpers that finished, or a call that ended first.
  yield* Effect.gen(function*() {
    const letter = yield* team.letters
    const who = yield* contact(letter.contactId)
    const answer = Reply.split(letter.text)
    const spoken = yield* receive(who, answer)
    const now = yield* Ref.get(line)
    if (now === undefined) return
    yield* now.show(answer)
    yield* now.who.id === who.id
      ? now.say(`You just finished something. The result: ${quote(spoken)}`, undefined, moreOf(answer))
      : now.say(`${who.name} just finished something: ${quote(spoken.slice(0, 200))} The user can say "call ${who.name}" to hear more.`)
  }).pipe(Effect.catch((error) => Effect.logWarning(error.message)), Effect.forever, Effect.forkScoped)

  // What a colleague would say in the middle of a call. Finished work can wait until the user asks.
  yield* Effect.gen(function*() {
    const need = yield* needs.news
    yield* journal.note("thread", `A thread ${needed[need.kind]}`, { about: need.title })
    const now = yield* Ref.get(line)
    if (now === undefined || need.kind === "done") return
    yield* now.say(`News from another thread, only as information: ${quote(aloud(need))} Tell the user in one sentence when they are not in the middle of something.`)
  }).pipe(Effect.catch((error) => Effect.logWarning(error)), Effect.forever, Effect.forkScoped)

  /** `spoke` is when the bot last said something on a call. Before that, the user has not heard its question. */
  const command = Effect.fnUntraced(function*(who: Contact, words: string, spoke = Infinity) {
    const { contacts } = yield* store.get
    const busy = (yield* team.busy)[who.id] !== undefined
    return hear(words, { who, contacts, busy, newest: contacts.findLast((c) => c.id !== chief), asks: spoke > (bots.since(who.id) ?? Infinity) })
  })

  // ------------------------------------------------------------------------------------------ hold to talk
  const turn = (contactId: string, said: Said, about?: string): Stream.Stream<TurnEvent> =>
    Stream.callback<TurnEvent>((out) =>
      Effect.gen(function*() {
        const who = yield* contact(contactId)
        const text = "text" in said ? said.text.trim() : yield* journal.timed("Relay turned your speech into text", ears.hear(said.audio))
        if (text === "") return yield* new RelayError({ message: "I did not hear any words. Hold the button while you speak." })
        yield* Queue.offer(out, { type: "heard", text })
        // During a call the answer belongs in the call, so the bot says it there.
        const now = yield* Ref.get(line)
        if (now?.who.id === contactId) return yield* now.typed(text)
        yield* remember(contactId, "you", text)

        const short = (words: string) => Effect.as(remember(contactId, "bot", words), words)
        const reply = yield* Effect.gen(function*() {
          const wanted = yield* command(who, text)
          if (wanted?.type === "call") {
            yield* Queue.offer(out, { type: "transfer", contactId: wanted.contactId })
            return ""
          }
          if (wanted?.type === "yes" || wanted?.type === "no") return yield* decide(who, wanted.type === "yes")
          if (wanted?.type === "stop") return yield* Effect.andThen(team.stop(who), short("Okay, stopped."))
          const answer = yield* askDesk(who, text, about)
          if (answer === undefined) return yield* short("Got it. I am adding that.")
          const spoken = yield* receive(who, answer)
          yield* Queue.offerAll(out, doings(answer))
          return spoken
        })
        for (const text of Reply.pieces(reply)) {
          // Typed words get a quiet answer. While the voice still downloads, the user reads it instead of waiting.
          const wav = "audio" in said && (yield* voice.status).state === "ready" ? yield* Effect.option(voice.say(text, who.voice, who.speed)) : Option.none()
          yield* Queue.offer(out, { type: "say", text, audio: Option.isSome(wav) ? Buffer.from(wav.value).toString("base64") : null })
        }
      }).pipe(
        Effect.catch((error) => Effect.andThen(journal.note("problem", error.message), Queue.offer(out, { type: "fault", text: error.message }))),
        Effect.ensuring(Queue.end(out))
      )
    )

  // --------------------------------------------------------------------------------------- live calls
  const call = (contactId: string, offer: string, from = ""): Stream.Stream<CallEvent> =>
    Stream.callback<CallEvent>((out) =>
      Effect.gen(function*() {
        const who = yield* contact(contactId)
        const waiting = yield* needs.all
        const looking = waiting.find((need) => need.id === from)
        if (from !== "" && looking === undefined && !invitations.has(from)) return yield* new RelayError({ message: "That Call button is too old. Press the green button here." })
        const { contacts, messages } = yield* store.get
        const about = quote(invitations.get(from) ?? "")
        const phone = yield* calls.open({
          offer,
          prompt: callPrompt(who, contacts, yield* team.ready, about, waiting, from),
          greeting: looking !== undefined
            ? "Skip the greeting. Say in one or two short sentences what the thread they are looking at wants, and ask them for the decision if it needs one."
            : `Greet them in a few words${about === "" ? "" : ", and show that you know what they called about"}.`,
          voice: who.voice,
          history: messages.filter((m) => m.contactId === contactId).slice(-remembered).map((m) => ({ from: m.from, text: m.text.slice(0, 600) }))
        })

        // One call at a time, like a phone. A new one takes the line from the old one.
        const over = yield* Deferred.make<string>()
        const talk = yield* Effect.scope
        let typed: Line["typed"] = () => Effect.void // until the call is ready for it
        const mine: Line = { who, say: phone.say, note: phone.note, over, typed: (text) => typed(text), show: (answer) => Effect.asVoid(Queue.offerAll(out, doings(answer))) }
        const before = yield* Ref.getAndSet(line, mine)
        if (before !== undefined) yield* Deferred.succeed(before.over, "The call moved to another bot or window.")

        // Words still being spoken when the call ends are kept too.
        const unfinished = { you: "", bot: "" }
        const heard: Array<string> = []
        const keep = (from: "you" | "bot", text: string) => {
          unfinished[from] = ""
          if (text !== "") heard.push(`${from === "you" ? "User" : who.name}: ${text}`)
          return remember(contactId, from, text)
        }
        yield* Effect.addFinalizer(() =>
          Effect.suspend(() => keep("you", unfinished.you.trim())).pipe(
            Effect.andThen(Effect.suspend(() => keep("bot", unfinished.bot.trim()))),
            Effect.ignore,
            Effect.andThen(Ref.update(line, (now) => now === mine ? undefined : now))
          )
        )
        const began = yield* Clock.currentTimeMillis
        yield* journal.note("call", `Call with ${who.name} started`)
        yield* Effect.addFinalizer(() => Effect.flatMap(Clock.currentTimeMillis, (now) => journal.note("call", `Call with ${who.name} ended`, { seconds: (now - began) / 1000 })))
        yield* Queue.offer(out, { type: "answer", sdp: phone.answer })
        // A regular tick lets the server notice a browser that went away without saying so.
        yield* Queue.offer(out, { type: "tick" }).pipe(Effect.delay("10 seconds"), Effect.forever, Effect.forkScoped)

        /** The last thing Relay did by itself. The voice often hands the same words over as well. */
        let done = { words: "", at: 0 }
        /** When the bot last spoke, and when it finished each thing it said. A "yes" is only for the question that came last. */
        let spoke = 0
        const finished: Array<number> = []
        const asked = () => finished.filter((at) => at > (bots.since(who.id) ?? 0)).length > 2 ? 0 : spoke
        const didAlready = (words: string) => Date.now() - done.at < 10_000 && letters(words).endsWith(done.words)
        const obey = Effect.fnUntraced(function*(wanted: Command, words: string) {
          if (didAlready(words)) return
          done = { words: letters(words), at: Date.now() }
          if (wanted.type === "call") {
            yield* Effect.sleep("900 millis") // room for "Putting you through"
            return yield* Queue.offer(out, { type: "transfer", contactId: wanted.contactId })
          }
          if (wanted.type === "hangup") {
            yield* Effect.sleep("2500 millis") // room for "Bye"
            return yield* Deferred.succeed(over, "")
          }
          if (wanted.type === "yes" || wanted.type === "no") {
            const text = yield* decide(who, wanted.type === "yes")
            yield* Queue.offer(out, { type: "work" })
            return yield* phone.say(quote(text))
          }
          yield* team.stop(who)
          yield* phone.note("Your desk has stopped.")
        }, Effect.catch((error) => phone.say(`That did not work: ${error.message}`)))

        let result = "", jobs = 0
        /** The bot talks on while its desk works. Later words join that work instead of waiting for it. */
        const toDesk = Effect.fnUntraced(function*(request: string, id?: string) {
          if (request !== "" && didAlready(request)) return
          const meant = yield* command(who, request, asked())
          if (meant !== undefined) return yield* obey(meant, request)
          // "Okay" is a request only when it answers a question.
          const asking = heard.slice(-6).some((line) => !line.startsWith("User:") && line.includes("?"))
          if (request === "" || (isSmall(request) && !asking)) {
            return yield* phone.note(
              jobs > 0 || (yield* team.busy)[who.id] !== undefined ? "Your desk has that already and still works on it. Do not hand it over again. The result is coming."
                : result !== "" ? `Your desk has nothing new to do. Its last result was: ${result} If you told the user already, just go on talking. If not, tell them now. If they want something else, ask them to say it again.`
                : "The user asked for nothing new. If you did not understand them, ask them to say it again.", id)
          }
          yield* Queue.offer(out, { type: "working", on: true })
          const context = `${about === "" ? "" : `<thread>\n${about}\n</thread>\n\n`}<call>\n${quote(heard.slice(-8).join("\n"))}\n</call>`
          jobs++
          const answer = yield* askDesk(who, `${context}\n\nThe user is on the phone and wants this now: ${request}`, looking?.id).pipe(Effect.ensuring(Effect.sync(() => { jobs-- })))
          if (answer === undefined) return yield* phone.note("Your desk has that too now. Keep talking; the result is still coming.", id)
          const spoken = yield* receive(who, answer)
          yield* Queue.offerAll(out, [...doings(answer), { type: "working", on: false }, { type: "work" }])
          result = quote(spoken)
          yield* phone.say(`The result: ${result}`, id, moreOf(answer))
          if (answer.hangup) yield* Effect.andThen(Effect.sleep("2 seconds"), obey({ type: "hangup" }, request))
        }, (effect, _, id) =>
          effect.pipe(Effect.catch((error) =>
            journal.note("problem", error.message).pipe(
              Effect.andThen(Queue.offerAll(out, [{ type: "working", on: false }, { type: "fault", text: error.message }])),
              Effect.andThen(phone.say(`That could not be done: ${error.message}`, id))
            )
          )))

        typed = (text) =>
          Effect.gen(function*() {
            yield* keep("you", text)
            const wanted = yield* command(who, text, asked())
            if (wanted !== undefined) return yield* obey(wanted, text)
            yield* phone.note(`The user typed this instead of saying it: “${quote(text)}” Your desk has it already, so do not hand it over. The result is coming.`)
            yield* toDesk(text, undefined)
          }).pipe(Effect.catch((error) => Effect.logWarning(error.message)), Effect.forkIn(talk), Effect.asVoid)

        while (true) {
          const news = yield* phone.next.pipe(
            Effect.timeoutOrElse({
              duration: `${config.quietMinutes} minutes`,
              orElse: () => Effect.succeed({ type: "ended" as const, text: `Relay hung up after ${config.quietMinutes} quiet minutes.` })
            }),
            Effect.raceFirst(Effect.map(Deferred.await(over), (text) => ({ type: "ended" as const, text })))
          )
          if (news.type === "asked") {
            yield* toDesk(news.text, news.id).pipe(Effect.forkScoped)
            continue
          }
          yield* Queue.offer(out, news)
          if (news.type === "ended") return
          if (news.type === "fault") {
            yield* journal.note("problem", news.text)
            continue
          }
          if (news.type === "words") {
            if (news.from === "bot") spoke = Date.now()
            unfinished[news.from] += news.text
            continue
          }
          yield* keep(news.from, news.text)
          if (news.from === "bot") finished.push(spoke = Date.now())
          const wanted = news.from === "you" ? yield* command(who, news.text, asked()) : undefined
          if (wanted !== undefined) yield* obey(wanted, news.text).pipe(Effect.forkScoped)
        }
      }).pipe(
        Effect.scoped,
        Effect.catch((error) => Effect.andThen(journal.note("problem", error.message), Queue.offer(out, { type: "ended", text: error.message }))),
        Effect.ensuring(Queue.end(out))
      )
    )

  return Relay.of({
    saved: store.get,
    busy: team.busy,
    stop: Effect.fn("Relay.stop")(function*(contactId) {
      yield* team.stop(yield* contact(contactId)).pipe(Effect.mapError(({ message }) => new RelayError({ message })))
    }),
    turn,
    call,
    brief: Effect.gen(function*() {
      const who = yield* contact(chief)
      const answer = yield* askDesk(who, briefing)
      if (answer === undefined) return false
      yield* receive(who, answer, "brief")
      return true
    }),
    invited: (id) => Effect.sync(() => invitations.has(id)),
    invite: Effect.fn("Relay.invite")(function*(name, about) {
      const { contacts } = yield* store.get
      const wanted = name.trim().toLowerCase()
      const who = wanted === "" ? contacts[0] : contacts.find((c) => c.name.toLowerCase() === wanted) ?? contacts.find((c) => c.name.toLowerCase().split(" ")[0] === wanted)
      if (who === undefined) return yield* new RelayError({ message: `There is no bot named ${name}. There are: ${contacts.map((c) => c.name).join(", ")}.` })
      const id = yield* newId
      invitations.set(id, about.trim().slice(0, 4000))
      if (invitations.size > 100) invitations.delete(invitations.keys().next().value!)
      return { id, who }
    }),
    change: Effect.fn("Relay.change")(function*(id, wanted) {
      const before = yield* contact(id)
      const after = yield* bots.make({ type: "update", id, fields: { ...(wanted.voice === undefined ? {} : { voice: pickVoice(wanted.voice) }), ...(wanted.speed === undefined ? {} : { speed: pickSpeed(wanted.speed) }) } }).pipe(refused)
      // A call that is going on follows at once, and the user hears the difference.
      const now = yield* Ref.get(line), pace = paceOf(after.speed)
      if (now?.who.id === id && pace !== paceOf(before.speed)) {
        yield* now.note(`The user changed your pace. It replaces the one from before: ${pace.words}`)
        yield* now.say("Ask the user in three or four words, at your new pace, if this is better.")
      }
      return after
    }),
    remove: (id) => Effect.asVoid(bots.make({ type: "delete", id })).pipe(refused),
    decide: Effect.fn("Relay.decide")(function*(card, yes) {
      const id = bots.cardOf(card)
      if (id === undefined) return yield* new RelayError({ message: "That changed in the meantime. Look at it again." })
      const text = yield* decide(yield* contact(id), yes)
      const now = yield* Ref.get(line)
      if (now?.who.id === id) yield* now.say(quote(text))
      return text
    })
  })
})

export const layer = Layer.effect(Relay, make)
