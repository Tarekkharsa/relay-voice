/**
 * The Codex app-server: how Relay reaches a ChatGPT subscription. It is the user's own Codex with its own sign-in. Codex
 * keeps the key and Relay never sees it. Relay starts Codex without anything that could act on this computer.
 */
import { Effect, Schema } from "effect"
import { config } from "./Config.ts"
import * as LineProcess from "./LineProcess.ts"

export class CodexError extends Schema.TaggedError<CodexError>()("CodexError", { message: Schema.String }) {}

const off = [
  "plugins", "apps", "shell_tool", "unified_exec", "multi_agent", "image_generation", "browser_use",
  "browser_use_external", "in_app_browser", "computer_use", "code_mode_host", "goals", "sleep_tool",
  "tool_suggest", "hooks", "skill_mcp_dependency_install", "workspace_dependencies"
]
/** The only things a talking bot may produce. Anything else is a tool. */
const speechItems = new Set(["userMessage", "agentMessage", "reasoning"])

/** A request from Codex (id and method together) or any non-speech item means it wants a tool. */
export const wantsTool = ({ id, method, params }: any): boolean =>
  (id !== undefined && method !== undefined) || (method === "item/started" && !speechItems.has(params.item.type))

export const parse = (line: string): any => {
  try {
    return JSON.parse(line)
  } catch {
    return undefined
  }
}

/** Who pays for a call. Only a ChatGPT plan may. */
export interface Account {
  readonly type: "chatgpt" | "other"
  /** The email, workspace and plan, for the user to check. */
  readonly text: string
}

/** One Codex process, closed with the scope. */
export const connect = Effect.gen(function*() {
  const codex = yield* LineProcess.open(
    config.codex.command,
    ["app-server", ...off.flatMap((feature) => ["--disable", feature])],
    { cwd: config.emptyDir, env: { OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined, CODEX_ACCESS_TOKEN: undefined } }
  ).pipe(Effect.mapError(() => new CodexError({ message: "Could not start Codex. Check that it is installed on this computer." })))

  let lastId = 0
  const early: Array<string> = []
  const send = (method: string, params: unknown) => Effect.suspend(() => codex.send({ id: ++lastId, method, params }))

  /** Waits for the answer. Events that arrive first are kept for `next`. */
  const request = Effect.fnUntraced(function*(method: string, params: unknown) {
    yield* send(method, params)
    const id = lastId
    while (true) {
      const line = yield* codex.next
      const event = parse(line)
      if (event?.id !== id) {
        early.push(line)
        continue
      }
      if (event.error) return yield* new CodexError({ message: `ChatGPT: ${String(event.error.message).slice(0, 300)}` })
      return event.result
    }
  }, (effect) =>
    effect.pipe(
      Effect.timeout("20 seconds"),
      Effect.mapError((error) =>
        error instanceof CodexError
          ? error
          : new CodexError({ message: "ChatGPT did not start. Try again." })
      )
    ))

  yield* request("initialize", {
    clientInfo: { name: "relay", title: "Relay", version: "0.0.1" },
    capabilities: { experimentalApi: true, requestAttestation: false }
  })
  yield* codex.send({ method: "initialized" })
  return {
    send,
    request,
    /** Fails with "closed" once Codex has gone. */
    next: Effect.suspend((): Effect.Effect<string, "closed"> => early.length > 0 ? Effect.succeed(early.shift()!) : codex.next),
    /** The account Codex is signed in with, if any. */
    account: request("account/read", { refreshToken: false }).pipe(
      Effect.map(({ account }): Account | undefined =>
        account === null || account === undefined
          ? undefined
          : { type: account.type === "chatgpt" ? "chatgpt" : "other", text: [account.email, account.workspaceName, account.planType].filter(Boolean).join(" · ") }
      )
    )
  }
})

/** Codex with one thread, both closed with the scope. */
export const open = Effect.fn("Codex.open")(function*(instructions: string) {
  const codex = yield* connect
  // Checked for every call, because the user can sign in to Codex with something else at any time.
  if ((yield* codex.account)?.type !== "chatgpt") return yield* new CodexError({ message: "Codex is not signed in with a ChatGPT plan, and Relay uses nothing else for calls." })
  const { thread } = yield* codex.request("thread/start", {
    model: config.codex.model,
    cwd: config.emptyDir,
    approvalPolicy: "never",
    sandbox: "read-only",
    ephemeral: true,
    baseInstructions: instructions,
    config: { mcp_servers: {}, web_search: "disabled" }
  })

  return { ...codex, threadId: thread.id as string }
})
