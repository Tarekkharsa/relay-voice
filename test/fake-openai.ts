/** A stand-in for OpenAI: the few web calls Relay makes, and one WebSocket with short text messages. */
import { createHash } from "node:crypto"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"

export const goodKey = "sk-test-0123456789abcdefWXYZ"

export const fakeOpenAi = async () => {
  const asked: Array<string> = [], created: Array<any> = [], heard: Array<any> = []
  let line: Duplex | undefined
  const allowed = (header = "") => header === `Bearer ${goodKey}`
  const send = (event: unknown) => {
    const text = Buffer.from(JSON.stringify(event))
    line?.write(Buffer.concat([text.length < 126 ? Buffer.from([0x81, text.length]) : Buffer.from([0x81, 126, text.length >> 8, text.length & 255]), text]))
  }
  const server = createServer(async (request, response) => {
    const { headers, method, url } = request
    asked.push(`${method} ${url} ${headers.authorization?.slice(7)}`)
    let body = ""
    for await (const part of request) body += part
    const reply = (status: number, value: unknown) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value))
    if (!allowed(headers.authorization)) return reply(401, { error: { message: "Incorrect API key provided" } })
    if (method === "GET") return reply(200, {})
    const call = JSON.parse(body)
    if (call.transport.sdp === "poor") return reply(429, { error: { message: "You have no credit left." } })
    created.push(call)
    reply(201, { session: { id: "live_1" }, transport: { type: "webrtc", sdp: `answer to ${call.transport.sdp}` } })
  })
  server.on("upgrade", ({ headers, url }, socket) => {
    if (!allowed(headers.authorization) || url !== "/live/sessions/live_1/attach") return socket.end("HTTP/1.1 401 No\r\n\r\n")
    const accept = createHash("sha1").update(`${headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64")
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
    line = socket
    let rest = Buffer.alloc(0)
    socket.on("error", () => {}).on("data", (data) => {
      rest = Buffer.concat([rest, data])
      while (rest.length >= 6) {
        const short = rest[1]! & 127, head = short === 126 ? 4 : 2, size = short === 126 ? rest.readUInt16BE(2) : short
        if (rest.length < head + 4 + size) return
        const mask = rest.subarray(head, head + 4), text = rest.subarray(head + 4, head + 4 + size).map((byte, i) => byte ^ mask[i % 4]!)
        const kind = rest[0]! & 15
        rest = rest.subarray(head + 4 + size)
        if (kind !== 1) { socket.end(); return }
        const event = JSON.parse(Buffer.from(text).toString())
        heard.push(event)
        if (event.type === "session.close") send({ type: "session.closed", reason: "close_requested" })
      }
    })
  })
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready))
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked, created, heard, send,
    close: () => { line?.destroy(); server.closeAllConnections(); server.close() }
  }
}
