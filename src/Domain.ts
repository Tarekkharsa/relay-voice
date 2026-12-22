/** The words Relay uses. Every other module, the window and the saved file share these. */
import { Schema } from "effect"

export const BrainId = Schema.Literals(["claude", "chatgpt"])
export type BrainId = typeof BrainId.Type

/** `chatgpt` is the plan the user's own Codex is signed in with. `openai` is the user's own API key. */
export const LiveWay = Schema.Literals(["chatgpt", "openai"])
export type LiveWay = typeof LiveWay.Type

/** What a bot may do in T3 Code, from least to most. The words are T3 Code's own. */
export const Access = Schema.Literals(["approval-required", "auto-accept-edits", "auto", "full-access"])
export type Access = typeof Access.Type

/** A bot's own thread in T3 Code, where it works with real tools. */
export const Desk = Schema.Struct({
  threadId: Schema.String,
  link: Schema.String,
  /** The last answer Relay has already passed on. */
  heard: Schema.String,
  /** Who the bot was told to be. When this changes, Relay tells it again. */
  about: Schema.String,
  /** The access it was started with, which cannot change later. A missing one is "auto". */
  access: Schema.optionalKey(Access),
  /** Which set of tools it was started with. It keeps those too. */
  tools: Schema.optionalKey(Schema.Number)
})
export type Desk = typeof Desk.Type

export const Contact = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  role: Schema.String,
  instructions: Schema.String,
  voice: Schema.String,
  speed: Schema.Number,
  brain: BrainId,
  desk: Schema.optionalKey(Desk),
  /** Its folder, when that is not made from its name. */
  folder: Schema.optionalKey(Schema.String),
  /** Only for the main bot: what the user chose, so that a newer Relay does not replace it. */
  own: Schema.optionalKey(Schema.Array(Schema.Literals(["name", "role", "instructions"])))
})
export type Contact = typeof Contact.Type

export const Message = Schema.Struct({
  contactId: Schema.String,
  from: Schema.Literals(["you", "bot"]),
  text: Schema.String,
  at: Schema.String,
  /** `work` is a written result from the bot's desk, and `brief` is the morning brief. Everything else was said or typed. */
  kind: Schema.optionalKey(Schema.Literals(["work", "brief"]))
})
export type Message = typeof Message.Type

/** What a bot writes when it wants to create another bot. */
export const ContactDraft = Schema.Struct({
  name: Schema.String,
  role: Schema.String,
  instructions: Schema.String,
  voice: Schema.optionalKey(Schema.String),
  speed: Schema.optionalKey(Schema.Number),
  brain: Schema.optionalKey(BrainId)
})
export type ContactDraft = typeof ContactDraft.Type

export const Question = Schema.Struct({
  id: Schema.String,
  question: Schema.String,
  /** `value` is what the thread wants to get back. */
  options: Schema.Array(Schema.Struct({ label: Schema.String, value: Schema.String, description: Schema.optionalKey(Schema.String) })),
  /** The user may pick more than one. */
  several: Schema.Boolean
})
export type Question = typeof Question.Type

/** A thread in T3 Code that the user should know about, the morning brief, or a change of the bots that needs a yes. */
export const Need = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["question", "approval", "failed", "done", "brief", "change"]),
  title: Schema.String,
  /** One or two sentences: the question, or how it ended. */
  text: Schema.String,
  /** For who wants to read all of it, such as the instructions of a new bot. */
  more: Schema.optionalKey(Schema.String),
  questions: Schema.Array(Question),
  threadId: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  /** Another computer that is linked in T3 Code. Missing for this one. */
  environmentId: Schema.optionalKey(Schema.String),
  /** Its name. "this computer" only when there are others too. */
  computer: Schema.optionalKey(Schema.String),
  /** Opens the thread in T3 Code's app. */
  address: Schema.optionalKey(Schema.String),
  /** The thread has more access than Relay, so only the user can answer there. */
  locked: Schema.Boolean,
  at: Schema.String
})
export type Need = typeof Need.Type

/** Another computer the user linked in T3 Code, and what the bots may do there. */
export const Computer = Schema.Struct({ name: Schema.String, access: Schema.String, awake: Schema.Boolean })
export type Computer = typeof Computer.Type

/** One line of the activity log. */
export const Entry = Schema.Struct({
  at: Schema.String,
  kind: Schema.Literals(["call", "work", "thread", "relay", "bot", "problem"]),
  text: Schema.String,
  about: Schema.optionalKey(Schema.String),
  seconds: Schema.optionalKey(Schema.Number),
  /** A change of a bot, which the user can take back with this id. */
  change: Schema.optionalKey(Schema.String)
})
export type Entry = typeof Entry.Type

/** How far a tool may go. `look` and `act` are for the screen, and everything else is on or off. */
export const Reach = Schema.Literals(["off", "look", "act", "on"])
export type Reach = typeof Reach.Type

/** Something the bots can use besides T3 Code. */
export const Integration = Schema.Struct({
  /** "screen", "codex", "chrome", "apps", or "server:" and the name of a tool server in T3 Code. */
  id: Schema.String,
  /** `impossible` means that it does not exist for this kind of computer, and `unknown` that macOS lets nobody look. */
  state: Schema.Literals(["missing", "installing", "failed", "ready", "impossible", "unknown"]),
  /** The app it belongs to, when that is on this computer. */
  app: Schema.optionalKey(Schema.String),
  reach: Reach,
  version: Schema.optionalKey(Schema.String),
  /** Only on a Mac: whether macOS lets T3 Code see the screen and use the apps on it. Empty until a bot has started. */
  allowed: Schema.optionalKey(Schema.Struct({ see: Schema.optionalKey(Schema.Boolean), use: Schema.optionalKey(Schema.Boolean) }))
})
export type Integration = typeof Integration.Type

/** A Relay that can be installed. */
export const Newer = Schema.Struct({ version: Schema.String, state: Schema.Literals(["ready", "installing", "failed"]) })
export type Newer = typeof Newer.Type

/** Atlas says every morning what needs the user. */
export const Morning = Schema.Struct({
  on: Schema.Boolean,
  /** The user's own clock, as "09:00". */
  at: Schema.String.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
  weekends: Schema.Boolean,
  /** The last day it was made, as "2026-12-22". */
  last: Schema.optionalKey(Schema.String)
})
export type Morning = typeof Morning.Type

/** One change of a bot: how it was, and how it became. Without `before` it was created, and without `after` deleted. */
export const Change = Schema.Struct({
  id: Schema.String,
  before: Schema.optionalKey(Contact),
  after: Schema.optionalKey(Contact),
  /** What was said with a deleted bot. */
  messages: Schema.optionalKey(Schema.Array(Message))
})
export type Change = typeof Change.Type

export const Saved = Schema.Struct({
  contacts: Schema.Array(Contact),
  messages: Schema.Array(Message),
  /** How the user pays for live voice. Without it, voice stays on this computer. */
  live: Schema.optionalKey(LiveWay),
  morning: Schema.optionalKey(Morning),
  /** Goes up each time the user changes what the bots can use. */
  tools: Schema.optionalKey(Schema.Number),
  /** The last changes of the bots, the newest last. */
  changes: Schema.optionalKey(Schema.Array(Change))
})
export type Saved = typeof Saved.Type

/** One line of news about a hold-to-talk exchange. */
export const TurnEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("heard"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("say"), text: Schema.String, audio: Schema.NullOr(Schema.String) }),
  /** Show this thread in T3 Code. */
  Schema.Struct({ type: Schema.Literal("open"), address: Schema.String }),
  /** Put this in the user's clipboard. */
  Schema.Struct({ type: Schema.Literal("copy"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("transfer"), contactId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("fault"), text: Schema.String })
])
export type TurnEvent = typeof TurnEvent.Type

const Speaker = Schema.Literals(["you", "bot"])
/** One line of news about a live call. The first is always the answer the browser needs to connect. */
export const CallEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("answer"), sdp: Schema.String }),
  Schema.Struct({ type: Schema.Literal("words"), from: Speaker, text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("line"), from: Speaker, text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("working"), on: Schema.Boolean }),
  /** A written result has just joined the conversation. */
  Schema.Struct({ type: Schema.Literal("work") }),
  /** Show this thread in T3 Code. */
  Schema.Struct({ type: Schema.Literal("open"), address: Schema.String }),
  /** Put this in the user's clipboard. */
  Schema.Struct({ type: Schema.Literal("copy"), text: Schema.String }),
  /** The user asked for somebody else. The browser places that call. */
  Schema.Struct({ type: Schema.Literal("transfer"), contactId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("fault"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("ended"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("tick") })
])
export type CallEvent = typeof CallEvent.Type
