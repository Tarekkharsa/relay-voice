/**
 * The few things a user can do by just saying them. Relay checks the user's own words here, without any AI,
 * so a bot or a web page can never do them in the user's name. When in doubt, the answer is no.
 */
import type { Contact } from "./Domain.ts"

export type Command =
  | { readonly type: "stop" }
  | { readonly type: "call"; readonly contactId: string }
  | { readonly type: "hangup" }

const small = "um|uh|uhm|so|and|ok|okay|yes|yeah|yep|sure|alright|all right|right|please|now|then|just|hey|hi|well|cool|great|good|perfect|nice|thanks|thank you"
const doubt = /\b(don't|dont|do not|not|no|never|wait|stop|why|can't|cannot|didn't|won't|if|when|once|after|before|until|first|but|change|instead)\b/
const polite = "((can|could|will|would) you )?((go ahead|let's|lets|you can|i want you to|i'd like you to)( and)? )?"
const stop = /^((you can|please) )?(stop|cancel|drop|forget) (it|that|this|the work|working|working on (it|that|this))$|^never ?mind$/
const hangup = /^((you can|let's|please) )?(hang up|end the call|end call|put down the phone|put the phone down|goodbye|good bye|bye|bye bye)$/
/** Clear enough anywhere in what was said: "Okay, let's end this call now, then we'll see." */
const endCall = /^((ok|okay|um|uh|so|please|can you|you can|let's|lets|just) )*(end|finish|stop) (this|the|our) (call|phone call)( now| please| here)?$/
const call = new RegExp(`^${polite}(i want to |i'd like to |let me |let's )?(call|get|get me|interview|talk to|talk with|speak to|speak with|switch to|switch me to|put me through to|connect me to|connect me with) (.+)$`)

const plain = (text: string) => text.toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim()

export const hear = (words: string, now: {
  /** The bot on the line. Saying its name does not change a command. */
  readonly who: Contact
  readonly contacts: ReadonlyArray<Contact>
  /** Whether this bot's desk is working on something. */
  readonly busy: boolean
  /** Who "her", "him" or "them" is: the last bot created. */
  readonly newest: Contact | undefined
}): Command | undefined => {
  const names = (c: Contact) => [plain(c.name), plain(c.name).split(" ")[0]!]
  const filler = new RegExp(`^(${small}|${plain(now.who.name)}) | (${small}|${plain(now.who.name)})$`)
  const all = plain(words)
  // Only the last thing said counts: "Looks good. Send it."
  let last = plain(words.split(/[.!?,;—]+/).filter((part) => plain(part) !== "" && !new RegExp(`^(${small}|${plain(now.who.name)})$`).test(plain(part))).at(-1) ?? "")
  while (filler.test(last)) last = last.replace(filler, "")

  if (now.busy && stop.test(last)) return { type: "stop" }
  if (hangup.test(last) || words.split(/[.!?,;—]+/).some((part) => endCall.test(plain(part)))) return { type: "hangup" }
  const name = doubt.test(all) ? undefined : call.exec(last)?.at(-1)
  if (name === undefined) return undefined
  const found = /^(her|him|them|it|the new (one|bot))$/.test(name) ? now.newest : now.contacts.find((c) => names(c).includes(name))
  return found === undefined || found.id === now.who.id ? undefined : { type: "call", contactId: found.id }
}
