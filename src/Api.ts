/** Everything another program can ask Relay to do. The OpenAPI file and the handlers both come from this. */
import { Schema } from "effect"
import { HttpApi, HttpApiEndpoint, HttpApiGroup, HttpApiSchema } from "effect/http-api"
import { Access, Computer, Contact, Entry, Integration, LiveWay, Message, Morning, Need, Newer, Reach } from "./Domain.ts"
import { Status } from "./Status.ts"

export class Refused extends Schema.TaggedError<Refused>()("Refused", { message: Schema.String }) {}
const refused = Refused.pipe(HttpApiSchema.status(409))

/** A step that needs a real browser: a sign-in at T3 Code (for this access, or to change tools) or ChatGPT, or pasting an OpenAI key. */
export const GoOn = Schema.Struct({ to: Schema.Literals(["t3", "chatgpt", "openai"]), access: Schema.optionalKey(Access), tools: Schema.optionalKey(Schema.Boolean) })

export const Snapshot = Schema.Struct({
  contacts: Schema.Array(Contact),
  /** The last words with each bot, by contact id, the newest last. The whole story is in the bot's T3 Code thread. */
  talk: Schema.Record(Schema.String, Schema.Array(Message)),
  /** What each busy bot is doing right now, by contact id. */
  busy: Schema.Record(Schema.String, Schema.String),
  /** The user's threads that have a question, need an approval, failed or are done. The most urgent comes first. */
  needs: Schema.Array(Need),
  /** The user's other computers that the bots can reach. */
  computers: Schema.Array(Computer),
  morning: Morning,
  /** A newer Relay, or how its installation goes. */
  update: Schema.optionalKey(Newer),
  voices: Schema.Array(Schema.Struct({ id: Schema.String, label: Schema.String })),
  /** What the speed means on a live call: the first one that is not slower. */
  paces: Schema.Array(Schema.Struct({ upTo: Schema.Number, label: Schema.String })),
  /** Live calls, hold to talk (ears and voice), and the place where the bots work. */
  calls: Schema.Struct({ ...Status.fields, way: Schema.optionalKey(LiveWay) }),
  /** The end of the saved OpenAI key. The key itself never leaves Relay. */
  key: Schema.optionalKey(Schema.String),
  ears: Status,
  voice: Status,
  t3: Schema.Struct({ ...Status.fields, access: Access }),
  /** An open page loads itself again when this changes, so nobody keeps using an old one. */
  version: Schema.String,
  /** The Mac app opened the browser for this. The page that loads next does it. */
  goOn: Schema.optionalKey(GoOn)
})

const id = { id: Schema.String }

export class Api extends HttpApi.make("relay").add(
  HttpApiGroup.make("relay").add(
    HttpApiEndpoint.get("snapshot", "/api/state", { success: Snapshot }),
    HttpApiEndpoint.patch("change", "/api/contacts/:id", {
      params: id,
      payload: Schema.Struct({ voice: Schema.optionalKey(Schema.String), speed: Schema.optionalKey(Schema.Number) }),
      success: Contact,
      error: refused
    }),
    HttpApiEndpoint.delete("remove", "/api/contacts/:id", { params: id, error: refused }),
    /** Stop what a bot is working on, and its helpers. */
    HttpApiEndpoint.post("stop", "/api/contacts/:id/stop", { params: id, error: refused }),
    /** What the bots can use besides T3 Code. */
    HttpApiEndpoint.get("integrations", "/api/integrations", { success: Schema.Array(Integration), error: refused }),
    /**
     * Turn one on or off. `done` is false when T3 Code first has to give Relay itself full access: connect with `tools`,
     * and Relay makes the change then.
     */
    HttpApiEndpoint.patch("integrate", "/api/integrations/:id", {
      params: id,
      payload: Schema.Struct({ reach: Reach }),
      success: Schema.Struct({ done: Schema.Boolean }),
      error: refused
    }),
    /** Get what the screen needs, or throw it away. */
    HttpApiEndpoint.post("getScreen", "/api/screen", { error: refused }),
    HttpApiEndpoint.delete("dropScreen", "/api/screen", { error: refused }),
    /** The activity log, oldest first. */
    HttpApiEndpoint.get("journal", "/api/journal", { success: Schema.Array(Entry) }),
    /** Take a change of a bot back. Only the ones that still have `change` in the log can be. */
    HttpApiEndpoint.post("undo", "/api/changes/:id/undo", { params: id, error: refused }),
    /** A page tells what went wrong in it, such as a microphone that is not allowed. */
    HttpApiEndpoint.post("trouble", "/api/journal", { payload: Schema.Struct({ text: Schema.NonEmptyString }) }),
    /** Install the newest Relay. It starts again by itself, and open pages load the new one. */
    HttpApiEndpoint.post("update", "/api/update", { error: refused }),
    HttpApiEndpoint.patch("morning", "/api/morning", { payload: Schema.Struct({ on: Schema.optionalKey(Schema.Boolean), at: Schema.optionalKey(Morning.fields.at), weekends: Schema.optionalKey(Schema.Boolean) }), error: refused }),
    /** Make a morning brief right now. */
    HttpApiEndpoint.post("brief", "/api/morning", { error: refused }),
    /** Answer the question of a thread or a bot that waits: an option's `value`, or other words. */
    HttpApiEndpoint.post("answer", "/api/needs", { payload: Schema.Struct({ id: Schema.String, answer: Schema.NonEmptyString }), error: refused }),
    /**
     * Relay's own sign-in to T3 Code: its page, where the user decides, and a code to paste there. With `access`, this
     * changes what the bots may do. No page in the answer means it is done, because T3 Code allowed that much before.
     * With `tools`, Relay itself gets the full access that a change of tools needs, and the bots keep theirs.
     * The Mac app has no real browser, so it asks with `inBrowser`: `browser` in the answer means "open Relay there".
     */
    HttpApiEndpoint.post("connect", "/api/t3", {
      payload: Schema.Struct({ access: Schema.optionalKey(Access), tools: Schema.optionalKey(Schema.Boolean), inBrowser: Schema.optionalKey(Schema.Boolean) }),
      success: Schema.Struct({ browser: Schema.optionalKey(Schema.Boolean), url: Schema.optionalKey(Schema.String), code: Schema.optionalKey(Schema.String) }),
      error: refused
    }),
    HttpApiEndpoint.delete("disconnect", "/api/t3"),
    HttpApiEndpoint.post("later", "/api/go-on", { payload: GoOn }),
    HttpApiEndpoint.delete("wentOn", "/api/go-on"),
    /**
     * Live voice. For ChatGPT, the first answer is the account that Codex uses. Send it back to agree. When Codex has
     * no sign-in yet, the answer is OpenAI's page and the code to type there.
     */
    HttpApiEndpoint.post("liveOn", "/api/live", {
      payload: Schema.Struct({ way: LiveWay, key: Schema.optionalKey(Schema.String), account: Schema.optionalKey(Schema.String) }),
      success: Schema.Struct({ account: Schema.optionalKey(Schema.String), url: Schema.optionalKey(Schema.String), code: Schema.optionalKey(Schema.String) }),
      error: refused
    }),
    HttpApiEndpoint.delete("liveOff", "/api/live", { error: refused }),
    HttpApiEndpoint.delete("forgetKey", "/api/live/key", { error: refused }),
    /** Whether a Call button in T3 Code made this id. Only then may a page call by itself. */
    HttpApiEndpoint.get("invited", "/api/invitations/:id", { params: id, success: Schema.Struct({ known: Schema.Boolean }) }),
    /** Take back what `phone` shared. */
    HttpApiEndpoint.delete("unshare", "/api/phone"),
    /** Share Relay with the user's phone. `code` is a QR code as SVG. */
    HttpApiEndpoint.post("phone", "/api/phone", { success: Schema.Struct({ url: Schema.String, code: Schema.String }), error: refused })
  )
) {}
