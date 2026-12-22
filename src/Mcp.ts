/** The few words of MCP, the language in which agents use tools, that Relay's own small servers need. */
import { Effect, Schema } from "effect"

const Message = Schema.fromJsonString(Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Struct({
    protocolVersion: Schema.optionalKey(Schema.String),
    name: Schema.optionalKey(Schema.String),
    uri: Schema.optionalKey(Schema.String),
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown))
  }))
}))

export interface Server {
  /** Some agents read only this until they need a tool, so it must say when the tools matter. */
  readonly instructions: string
  readonly tools: ReadonlyArray<{ readonly name: string }>
  readonly call: (name: string, args: Readonly<Record<string, unknown>>) => Effect.Effect<unknown>
  /** Pages that a tool can show. */
  readonly pages?: ReadonlyArray<{ readonly uri: string; readonly name: string; readonly mimeType: string; readonly text: string; readonly _meta: unknown }>
}

/** What a tool answers in words. */
export const words = (text: string, isError = false) => ({ content: [{ type: "text", text }], ...(isError ? { isError } : {}) })

/** One JSON-RPC message in, and its answer. A notification has none. */
export const answer = Effect.fn("Mcp.answer")(function*(text: string, server: Server) {
  const { id, method, params = {} } = yield* Schema.decodeEffect(Message)(text)
  if (id === undefined) return undefined
  const page = server.pages?.find(({ uri }) => uri === params.uri), tool = server.tools.find(({ name }) => name === params.name)
  const results: Record<string, Effect.Effect<unknown>> = {
    initialize: Effect.succeed({
      protocolVersion: params.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {}, ...(server.pages === undefined ? {} : { resources: {} }) },
      serverInfo: { name: "relay", title: "Relay", version: "0.1" },
      instructions: server.instructions
    }),
    ping: Effect.succeed({}),
    "tools/list": Effect.succeed({ tools: server.tools }),
    ...(tool === undefined ? {} : { "tools/call": server.call(tool.name, params.arguments ?? {}) }),
    ...(server.pages === undefined ? {} : { "resources/list": Effect.succeed({ resources: server.pages.map(({ mimeType, name, uri }) => ({ uri, name, mimeType })) }) }),
    ...(page === undefined ? {} : { "resources/read": Effect.succeed({ contents: [{ uri: page.uri, mimeType: page.mimeType, text: page.text, _meta: page._meta }] }) })
  }
  const result = Object.hasOwn(results, method) ? results[method] : undefined
  return JSON.stringify({ jsonrpc: "2.0", id, ...(result === undefined ? { error: { code: -32601, message: "Relay does not know that." } } : { result: yield* result }) })
}, Effect.catch(() => Effect.succeed(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Relay could not read that." } }))))
