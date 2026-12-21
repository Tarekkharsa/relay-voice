/** A child process that talks in JSON lines. It is closed with the scope that opened it. */
import { Effect, Queue, Stream } from "effect"
import { ChildProcess, ChildProcessSpawner } from "effect/process"

export const open = Effect.fn("LineProcess.open")(function*(
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd: string; readonly env?: Record<string, string | undefined> }
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const input = yield* Queue.unbounded<string>()
  const output = yield* Queue.unbounded<string, "closed">()
  const handle = yield* spawner.spawn(
    ChildProcess.make(command, args, {
      cwd: options.cwd,
      env: options.env ?? {},
      extendEnv: true,
      stdin: Stream.fromQueue(input).pipe(Stream.encodeText),
      stderr: "ignore",
      forceKillAfter: "2 seconds"
    })
  )
  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => Queue.offer(output, line)),
    Effect.ignore,
    Effect.ensuring(Queue.fail(output, "closed")),
    Effect.forkScoped
  )
  return {
    send: (value: unknown) => Queue.offer(input, JSON.stringify(value) + "\n").pipe(Effect.asVoid),
    /** Fails with "closed" once the process has gone. */
    next: Queue.take(output)
  }
})
