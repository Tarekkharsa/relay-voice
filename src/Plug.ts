/**
 * Relay inside T3 Code. T3 gives this small MCP server to its agents, so in any thread the user can say "call me
 * about this". The agent then shows a Call button (an MCP App) that opens Relay's window with a bot who already
 * knows what the thread is about. The call itself cannot live in the thread: T3 keeps such cards in a frame where
 * browsers never allow the microphone.
 */
import { Context, Effect, Layer, Schema } from "effect"
import { Away } from "./Away.ts"
import { config } from "./Config.ts"
import { Relay } from "./Relay.ts"

export class Plug extends Context.Service<Plug, {
  /** One JSON-RPC message in, and its answer. A notification has none. */
  readonly answer: (message: string) => Effect.Effect<string | undefined>
}>()("relay/Plug") {}

const Message = Schema.fromJsonString(Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Struct({
    protocolVersion: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    uri: Schema.optionalKey(Schema.String),
    arguments: Schema.optionalKey(Schema.Struct({ bot: Schema.optionalKey(Schema.String), about: Schema.optionalKey(Schema.String) }))
  }))
}))

const cardUri = "ui://relay/call.html"
const cardType = "text/html;profile=mcp-app"

const tool = {
  name: "call",
  title: "Call a bot",
  description:
    "Show a Call button, so the user can talk out loud with one of their Relay bots. Use it when the user asks to call somebody, to be called, or to talk about something by voice. " +
    "Then say in one short sentence that the button is there.",
  inputSchema: {
    type: "object",
    properties: {
      bot: { type: "string", description: "The bot's name. Leave it out for Atlas, the user's chief of staff." },
      about: {
        type: "string",
        description: "What the bot should know before it picks up: what this thread is about, where it stands, what is undecided, and this thread's id if you know it. Up to 300 words, no secrets."
      }
    }
  },
  annotations: { readOnlyHint: true, openWorldHint: false },
  _meta: { ui: { resourceUri: cardUri } }
}

/** One line in the thread: who, and the button. It asks T3 Code to open the link, and can do nothing else. */
const card = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Call</title><style>
:root{color-scheme:light dark}body{margin:0;padding:4px;font:15px/1.4 var(--font-sans,system-ui,sans-serif);color:light-dark(#27272a,#f4f4f5)}
main{display:flex;align-items:center;gap:14px;flex-wrap:wrap}button{font:inherit;font-weight:600;border:0;border-radius:99px;min-height:44px;padding:0 22px;cursor:pointer;background:light-dark(#6540dc,#a78bfa);color:light-dark(#fff,#1b1133);display:flex;align-items:center;gap:9px}
button:focus-visible{outline:3px solid light-dark(#a78bfa,#fff);outline-offset:2px}span{color:light-dark(#71717b,#a1a1aa)}</style>
<main hidden><button type="button"><svg aria-hidden="true" viewBox="0 0 24 24" width="18" height="18"><path fill="currentColor" d="M6.6 10.8a15 15 0 0 0 6.6 6.6l2.2-2.2a1 1 0 0 1 1-.25 11.4 11.4 0 0 0 3.6.57 1 1 0 0 1 1 1V20a1 1 0 0 1-1 1A17 17 0 0 1 3 4a1 1 0 0 1 1-1h3.5a1 1 0 0 1 1 1c0 1.25.2 2.45.57 3.57a1 1 0 0 1-.25 1z"/></svg><b></b></button><span></span></main><script>
const main=document.querySelector("main"),button=document.querySelector("button"),note=document.querySelector("span"),waiting=new Map;let id=0
const post=(message)=>parent.postMessage({jsonrpc:"2.0",...message},"*"),ask=(method,params)=>new Promise((done,failed)=>{waiting.set(++id,[done,failed]);post({id,method,params})})
const show=({name,role,path,here,away})=>{
  const url=away||here
  button.lastChild.textContent="Call "+name;note.textContent=role;main.hidden=false
  button.onclick=()=>ask("ui/open-link",{url:url+path}).catch(()=>{note.textContent="Open Relay yourself: "+url})
  post({method:"ui/notifications/size-changed",params:{height:document.documentElement.scrollHeight}})
}
addEventListener("message",({source,data})=>{
  if(source!==parent||data?.jsonrpc!=="2.0")return
  if(data.method==="ui/notifications/tool-result"){if(data.params?.structuredContent?.path)show(data.params.structuredContent);return}
  if(data.method==="ping"||data.method==="ui/resource-teardown")return post({id:data.id,result:{}})
  const it=waiting.get(data.id);if(!it||data.method)return;waiting.delete(data.id);data.error?it[1](data.error):it[0](data.result)
})
ask("ui/initialize",{appInfo:{name:"relay",version:"1"},appCapabilities:{},protocolVersion:"2026-01-26"}).then(()=>{post({method:"ui/notifications/initialized",params:{}})})
</script></html>`

export const layer = Layer.effect(Plug, Effect.gen(function*() {
  const relay = yield* Relay
  const away = yield* Away

  const call = Effect.fnUntraced(function*(bot: string, about: string) {
    const { id, who } = yield* relay.invite(bot, about)
    const address = yield* away.addressOf(config.port)
    return {
      content: [{ type: "text", text: `The button to call ${who.name} is on the user's screen.` }],
      structuredContent: { name: who.name, role: who.role, path: `/?call=${encodeURIComponent(who.id)}&from=${id}`, here: `http://localhost:${config.port}`, ...(address === undefined ? {} : { away: address }) }
    }
  }, Effect.catch(({ message }) => Effect.succeed({ content: [{ type: "text", text: message }], isError: true })))

  const answer = Effect.fn("Plug.answer")(function*(text: string) {
    const { id, method, params = {} } = yield* Schema.decodeEffect(Message)(text)
    if (id === undefined) return undefined
    const results: Record<string, Effect.Effect<unknown>> = {
      initialize: Effect.map(relay.saved, ({ contacts }) => ({
        protocolVersion: params.protocolVersion ?? "2025-06-18",
        capabilities: { tools: {}, resources: {} },
        serverInfo: { name: "relay", title: "Relay", version: "0.1" },
        // Some agents read only this until they need a tool, so it must say when Relay matters.
        instructions: `The user's voice bots: ${contacts.map((c) => c.name).join(", ")}. When the user wants to call one of them, or to talk about something out loud, use the "call" tool. It shows a Call button.`
      })),
      ping: Effect.succeed({}),
      "tools/list": Effect.succeed({ tools: [tool] }),
      "resources/list": Effect.succeed({ resources: [{ uri: cardUri, name: "Call button", mimeType: cardType }] }),
      ...(params.name === "call" ? { "tools/call": call(params.arguments?.bot ?? "", params.arguments?.about ?? "") } : {}),
      ...(params.uri === cardUri ? { "resources/read": Effect.succeed({ contents: [{ uri: cardUri, mimeType: cardType, text: card, _meta: { ui: { prefersBorder: false } } }] }) } : {})
    }
    const result = Object.hasOwn(results, method) ? results[method] : undefined
    return JSON.stringify({ jsonrpc: "2.0", id, ...(result === undefined ? { error: { code: -32601, message: "Relay does not know that." } } : { result: yield* result }) })
  }, Effect.catch(() => Effect.succeed(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Relay could not read that." } }))))

  return Plug.of({ answer })
}))
