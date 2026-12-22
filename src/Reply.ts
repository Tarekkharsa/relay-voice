/** Splits a bot's words into what to show, what to say aloud and which bots to add. Pure. */
import { Option, Schema } from "effect"
import { ContactDraft } from "./Domain.ts"

const decodeContact = Schema.decodeUnknownOption(Schema.fromJsonString(ContactDraft))
const tidy = (text: string) => text.replace(/[*_`#]+/g, "").replace(/\s+/g, " ").trim()

/** Where the next piece of speech ends, or -1. A comma may end a piece once it has `enough` letters. */
const nextBreak = (speech: string, enough: number): number => {
  for (const found of speech.matchAll(/[.!?…]+["'”’)\]]*(?=\s)|\n+|[,;:](?=\s)/g)) {
    if (/^[,;:]/.test(found[0]) && found.index < enough) continue
    return found.index + found[0].length
  }
  return -1
}

/** Pieces to read aloud one after another. The first is short, so the bot starts talking sooner. */
export const pieces = (text: string): ReadonlyArray<string> => {
  const parts: Array<string> = []
  let rest = text
  while (rest !== "") {
    const end = nextBreak(rest, parts.length > 0 ? 90 : 14)
    const piece = tidy(end === -1 ? rest : rest.slice(0, end))
    if (piece !== "") parts.push(piece)
    rest = end === -1 ? "" : rest.slice(end)
  }
  return parts
}

export interface Answer {
  /** The whole answer for the screen, without Relay's own blocks. */
  readonly shown: string
  /** Its first paragraph, fit to be read aloud. */
  readonly spoken: string
  readonly bots: ReadonlyArray<ContactDraft>
  readonly broken: boolean
  /** The thread to open in T3 Code on the user's screen, as an address its desktop app understands. */
  readonly open?: string
  /** Text for the user's clipboard. It is in `shown` too. */
  readonly copy?: string
  /** The user asked to end the call, in words Relay did not know. */
  readonly hangup?: boolean
}
/** Built from the two ids alone, so a bot can open a thread and nothing else. */
export const threadAddress = (link: string): string | undefined => {
  const [, place, thread] = /(?:t3-thread:\/\/v2|https:\/\/app\.t3\.codes\/threads)\/([\w-]+)\/([\w%:.-]+)/.exec(link) ?? []
  try {
    return place === undefined || thread === undefined ? undefined : `t3code://threads/${place}/${encodeURIComponent(decodeURIComponent(thread))}`
  } catch {
    return undefined
  }
}
/** Splits a finished answer from a bot's desk into what to show, what to say and which bots to add. */
export const split = (text: string): Answer => {
  const bots: Array<ContactDraft> = []
  let broken = false
  let open: string | undefined
  let copy: string | undefined
  let hangup = false
  const shown = text.replace(/<contact>([\s\S]*?)<\/contact>/g, (_, body: string) => {
    const draft = decodeContact(body.trim())
    if (Option.isSome(draft)) bots.push(draft.value)
    else broken = true
    return ""
  }).replace(/<open>([\s\S]*?)<\/open>/g, (_, link: string) => {
    open ??= threadAddress(link)
    return ""
  }).replace(/<copy>\n?([\s\S]*?)\n?<\/copy>/g, (_, text: string) => {
    if (text.trim() !== "") copy ??= text
    return text
  }).replace(/<hangup ?\/?>/g, () => {
    hangup = true
    return ""
  }).replace(/\n{3,}/g, "\n\n").trim()
  const first = shown.split(/\n\s*\n/)[0]!.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/https?:\/\/\S+/g, "").replace(/^\s*[-•]\s+/gm, "")
  const spoken = tidy(first)
  return { shown, bots, broken, ...(open === undefined ? {} : { open }), ...(copy === undefined ? {} : { copy }), ...(hangup ? { hangup } : {}), spoken: spoken.length <= 420 ? spoken : `${spoken.slice(0, 420).replace(/\s+\S*$/, "")}…` }
}
