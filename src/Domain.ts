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
  access: Schema.optionalKey(Access)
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
  desk: Schema.optionalKey(Desk)
})
export type Contact = typeof Contact.Type

export const Message = Schema.Struct({
  contactId: Schema.String,
  from: Schema.Literals(["you", "bot"]),
  text: Schema.String,
  at: Schema.String,
  /** `work` is a written result from the bot's desk. Everything else was said or typed. */
  kind: Schema.optionalKey(Schema.Literal("work"))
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

/** A thread in T3 Code that the user should know about. */
export const Need = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["question", "approval", "failed", "done"]),
  title: Schema.String,
  /** One or two sentences: the question, or how it ended. */
  text: Schema.String,
  questions: Schema.Array(Question),
  threadId: Schema.String,
  requestId: Schema.optionalKey(Schema.String),
  /** Another computer that is linked in T3 Code. Missing for this one. */
  environmentId: Schema.optionalKey(Schema.String),
  computer: Schema.optionalKey(Schema.String),
  /** Opens the thread in T3 Code's app. */
  address: Schema.optionalKey(Schema.String),
  /** The thread has more access than Relay, so only the user can answer there. */
  locked: Schema.Boolean,
  at: Schema.String
})
export type Need = typeof Need.Type

export const Saved = Schema.Struct({
  contacts: Schema.Array(Contact),
  messages: Schema.Array(Message),
  /** How the user pays for live voice. Without it, voice stays on this computer. */
  live: Schema.optionalKey(LiveWay)
})
export type Saved = typeof Saved.Type

/** One line of news about a hold-to-talk exchange. */
export const TurnEvent = Schema.Union([
  Schema.Struct({ type: Schema.Literal("heard"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("say"), text: Schema.String, audio: Schema.NullOr(Schema.String) }),
  Schema.Struct({ type: Schema.Literal("created"), contact: Contact }),
  /** Show this thread in T3 Code. */
  Schema.Struct({ type: Schema.Literal("open"), address: Schema.String }),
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
  Schema.Struct({ type: Schema.Literal("created"), contact: Contact }),
  /** Show this thread in T3 Code. */
  Schema.Struct({ type: Schema.Literal("open"), address: Schema.String }),
  /** The user asked for somebody else. The browser places that call. */
  Schema.Struct({ type: Schema.Literal("transfer"), contactId: Schema.String }),
  Schema.Struct({ type: Schema.Literal("fault"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("ended"), text: Schema.String }),
  Schema.Struct({ type: Schema.Literal("tick") })
])
export type CallEvent = typeof CallEvent.Type
