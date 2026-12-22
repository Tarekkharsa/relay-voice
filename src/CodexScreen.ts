/**
 * Codex computer use: OpenAI's own way to use the apps on a Mac. It comes with the ChatGPT app, and only bots that run on
 * ChatGPT get it, from their own Codex in T3 Code. Relay never starts it, because it answers only OpenAI's programs.
 * Relay turns it on or off for its bots alone, with a file in their folder that Codex reads.
 */
import { Effect, FileSystem, Schema } from "effect"
import { ChildProcessSpawner } from "effect/process"
import { dirname, join } from "node:path"
import * as Codex from "./Codex.ts"
import { config } from "./Config.ts"

export class CodexScreenError extends Schema.TaggedError<CodexScreenError>()("CodexScreenError", { message: Schema.String }) {}

/** Its name changed once. Either can be there, and both can be. */
const plugins = ["unified-computer-use@openai-bundled", "computer-use@openai-bundled"]
const first = "# Relay: Codex computer use for your bots. You change it in Relay's settings.", last = "# Relay: end"

/** The file with Relay's own lines in it. Nothing when the user wrote about the same thing there. Pure. */
export const withSwitch = (text: string, on: boolean): string | undefined => {
  const from = text.indexOf(first), to = text.indexOf(last, from)
  const rest = (from < 0 || to < 0 ? text : text.slice(0, from) + text.slice(to + last.length)).trim()
  if (plugins.some((name) => rest.includes(name))) return undefined
  const lines = plugins.map((name) => `[plugins.${JSON.stringify(name)}]\nenabled = ${on}`).join("\n\n")
  return `${rest === "" ? "" : `${rest}\n\n`}${first}\n${lines}\n${last}\n`
}

const file = join(config.home, ".codex", "config.toml")

/** What Codex would really do in the bots' folder, after all its own settings. */
const read = Effect.gen(function*() {
  const codex = yield* Codex.connect
  const isOn = Effect.map(codex.request("config/read", { cwd: config.home, includeLayers: false }), ({ config }): boolean => plugins.some((name) => config?.plugins?.[name]?.enabled === true))
  return { codex, isOn }
})

export const make = Effect.gen(function*() {
  const files = yield* FileSystem.FileSystem
  const here = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, yield* ChildProcessSpawner.ChildProcessSpawner)
  return {
    installed: files.exists(config.codex.screen).pipe(Effect.orElseSucceed(() => false)),
    /** When Codex does not answer, no bot can use it either. */
    isOn: read.pipe(Effect.flatMap(({ isOn }) => isOn), Effect.scoped, Effect.orElseSucceed(() => false), here),
    turn: Effect.fn("CodexScreen.turn")(function*(on: boolean) {
      const before = yield* files.readFileString(file).pipe(Effect.orElseSucceed(() => ""))
      const after = withSwitch(before, on)
      if (after === undefined) return yield* new CodexScreenError({ message: `You set Codex computer use yourself in ${file}. Change it there.` })
      yield* files.makeDirectory(dirname(file), { recursive: true }).pipe(
        Effect.andThen(files.writeFileString(file, after)),
        Effect.mapError(() => new CodexScreenError({ message: `Relay could not write ${file}.` }))
      )
      const { codex, isOn } = yield* read
      if ((yield* isOn) === on) return
      // Codex reads this file only in a folder it trusts. This one is Relay's own.
      yield* codex.request("config/value/write", { keyPath: `projects.${JSON.stringify(config.home)}.trust_level`, value: "trusted", mergeStrategy: "upsert" })
      if ((yield* isOn) !== on) return yield* new CodexScreenError({ message: "Codex did not accept the change. Look at its own settings in the ChatGPT app." })
    }, (effect) => effect.pipe(Effect.scoped, Effect.mapError(({ message }) => new CodexScreenError({ message })), here))
  }
})
