/**
 * Who is at the other end of a connection from this computer. An address such as localhost says nothing about that:
 * every account and every program on a shared computer can use it. The system knows which user owns the connection.
 */
import { execFile } from "node:child_process"
import { readFileSync } from "node:fs"
import type { Socket } from "node:net"

/** `system` is root, which also runs Tailscale. `unknown` means the system would not say. */
export type Peer = "user" | "system" | "other" | "unknown"

const me = process.getuid?.() ?? 0
const hex = (port: number) => port.toString(16).toUpperCase().padStart(4, "0")

/** Linux lists every connection with its owner. Pure, so it can be tested. */
export const ownerIn = (table: string, from: number, to: number, me: number): Peer | undefined => {
  for (const line of table.split("\n")) {
    const [, local, remote, state, , , , uid] = line.trim().split(/\s+/)
    if (!local?.endsWith(`:${hex(from)}`) || !remote?.endsWith(`:${hex(to)}`)) continue
    if (Number(uid) === me) return "user"
    // A connection its program already closed also shows 0, so only a living one counts as root's.
    return uid === "0" && state === "01" ? "system" : "other"
  }
  return undefined
}

const read = (path: string) => { try { return readFileSync(path, "utf8") } catch { return "" } }
/** Windows programs reach WSL from outside of what Linux can list. That computer has one user. */
const wsl = /microsoft/i.test(read("/proc/version"))

const ask = async (from: number, to: number): Promise<Peer> => {
  if (process.platform === "linux") {
    return ownerIn(read("/proc/net/tcp"), from, to, me) ?? ownerIn(read("/proc/net/tcp6"), from, to, me) ?? (wsl ? "user" : "other")
  }
  // macOS shows a user only their own connections.
  return new Promise((done) =>
    execFile("/usr/sbin/lsof", ["-nP", "-a", "-u", String(me), `-iTCP:${from}`, "-Fn"], { timeout: 5000 }, (_, list) =>
      done(list.split("\n").some((line) => line.includes(`:${from}->`) && line.endsWith(`:${to}`)) ? "user" : "unknown")))
}

const known = new WeakMap<Socket, Promise<Peer>>()
/** Asked once for each connection, as soon as it opens. */
export const peerOf = (socket: Socket): Promise<Peer> => {
  const found = known.get(socket) ?? ask(socket.remotePort ?? 0, socket.localPort ?? 0)
  known.set(socket, found)
  return found
}
