/** What every kind of live voice must do. To add a vendor, write one more `Way` and list it in `Calls.ts`. */
import { type Effect, Schema, type Scope } from "effect"
import type { Status } from "./Status.ts"

export class CallError extends Schema.TaggedError<CallError>()("CallError", { message: Schema.String }) {}

export type Speaker = "you" | "bot"
export type CallNews =
  /** Words as they are spoken. */
  | { readonly type: "words"; readonly from: Speaker; readonly text: string }
  /** The complete words, once that speaker has finished. */
  | { readonly type: "line"; readonly from: Speaker; readonly text: string }
  /**
   * The voice hands over something it cannot do itself. `text` is everything the user said since the last time, in
   * whole sentences. It is empty when the voice hands over the same thing again. Give `id` back with the result.
   */
  | { readonly type: "asked"; readonly text: string; readonly id?: string }
  /** Something went wrong, but the call goes on. */
  | { readonly type: "fault"; readonly text: string }
  | { readonly type: "ended"; readonly text: string }

export interface Call {
  /** The WebRTC answer for the browser. */
  readonly answer: string
  readonly next: Effect.Effect<CallNews>
  /** Something the user should hear now, in the bot's own words. `more` is for when they ask about it. */
  readonly say: (text: string, id?: string, more?: string) => Effect.Effect<void>
  /** Something only the voice should know. */
  readonly note: (text: string, id?: string) => Effect.Effect<void>
}

export interface CallRequest {
  /** The WebRTC offer from the browser. */
  readonly offer: string
  readonly prompt: string
  /** How to open the conversation. */
  readonly greeting: string
  /** The bot's own voice, from `Voices.ts`. */
  readonly voice: string
  readonly history: ReadonlyArray<{ readonly from: Speaker; readonly text: string }>
}

/** What the user typed or agreed to. */
export interface Choice {
  readonly key?: string
  /** The account the user saw and agreed to use. */
  readonly account?: string
}
/** What is left to do: agree to an account, or sign in on a page with a code. Empty when nothing is. */
export interface SignIn {
  readonly account?: string
  readonly url?: string
  readonly code?: string
}

export interface Way {
  /** Ready says which account pays. Failed says what the user must do. */
  readonly check: Effect.Effect<Status>
  /** Calls `done` once this way can be used, which may be after the user has signed in. */
  readonly turnOn: (done: (status: Status) => Effect.Effect<void, CallError>, choice: Choice) => Effect.Effect<SignIn, CallError>
  /** Stop waiting for a sign-in. */
  readonly turnOff: Effect.Effect<void>
  /** Closing the scope hangs up. */
  readonly open: (call: CallRequest) => Effect.Effect<Call, CallError, Scope.Scope>
}
