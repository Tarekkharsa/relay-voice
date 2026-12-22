/**
 * The few things a user can do by just saying them. Relay checks the user's own words here, without any AI,
 * so a bot or a web page can never do them in the user's name. When in doubt, the answer is no. Then the bot's desk
 * hears the words, and it may only end the call.
 */
import type { Contact } from "./Domain.ts"

export type Command =
  | { readonly type: "stop" }
  | { readonly type: "call"; readonly contactId: string }
  | { readonly type: "hangup" }
  /** The answer to a bot that wants to change something. */
  | { readonly type: "yes" }
  | { readonly type: "no" }

const small = "um|uh|uhm|so|and|ok|okay|yes|yeah|yep|sure|alright|all right|right|please|now|then|just|hey|hi|well|cool|great|good|perfect|nice|thanks|thank you"
const doubt = /\b(don't|dont|do not|not|no|never|wait|stop|why|can't|cannot|didn't|won't|if|when|once|after|before|until|first|but|change|instead)\b/
const polite = "((can|could|will|would) you )?((go ahead|let's|lets|you can|i want you to|i'd like you to)( and)? )?"
const stop = /^((you can|please) )?(stop|cancel|drop|forget) (it|that|this|the work|working|working on (it|that|this))$|^never ?mind$/
const bye = /^(goodbye|good bye|bye|bye bye)$/
/** Clear enough anywhere in what was said: "Okay, you can close this call. I will come back later." */
const endCall = new RegExp(
  `^((${small}|never mind|can you|could you|will you|would you|you can|you could|you may|we can|let's|lets|i want to|i want you to|i need you to|i'd like to|i'd like you to|go ahead) )*` +
  "((end|finish|stop|close|drop|leave|cut|quit|disconnect|terminate|hang up)( (this|the|our|my))? (call|phone call|phone)|hang up|put down the phone|put the phone down)" +
  "( (now|please|here|for me|for now|thanks|thank you|then))*( (i|i'll|we|we'll|see you|talk to you) .*)?$"
)
const call = new RegExp(`^${polite}(i want to |i'd like to |let me |let's )?(call|get|get me|interview|talk to|talk with|speak to|speak with|switch to|switch me to|put me through to|connect me to|connect me with) (.+)$`)

/** Only words that agree, and nothing else: "Yes, but make her British" is for the bot. */
const agree = "yes|yeah|yep|yup|sure|ok|okay|correct|exactly|absolutely|definitely|of course|do it|do that|go ahead|go for it|please do|sounds good|looks good|that's (good|fine|right|perfect|ok|okay)|perfect|(create|make|change|delete|remove) (it|him|her|them)|i agree|ja|oui|si|sí|sim|evet|да|نعم|أجل"
const refuse = "no|nope|nah|no thanks|no thank you|do not|don't|do not do (it|that)|don't do (it|that)|cancel( (it|that))?|never ?mind|forget (it|that)|leave it|nein|non|não|hayır|нет|لا"
const only = (words: string) => new RegExp(`^((${small}) )*(${words})( (${small}|${words}))*$`)
const isYes = only(agree), isNo = only(refuse)

/** Words that ask for nothing: "Okay", "Hurry up", "Mm-hmm". They can still answer a question. */
export const isSmall = (words: string) => new RegExp(`^((${small}|mm|hm|hmm|mhm|mm hmm|uh huh|wait|hurry up|hello|go on|correct|exactly)( |$))*$`).test(plain(words))

const plain = (text: string) => text.toLowerCase().replaceAll("’", "'").replace(/[^\p{L}\p{N}' ]+/gu, " ").replace(/\s+/g, " ").trim()

export const hear = (words: string, now: {
  /** The bot on the line. Saying its name does not change a command. */
  readonly who: Contact
  readonly contacts: ReadonlyArray<Contact>
  /** Whether this bot's desk is working on something. */
  readonly busy: boolean
  /** Who "her", "him" or "them" is: the last bot created. */
  readonly newest: Contact | undefined
  /** Whether this bot waits for a yes, and the user has heard its question. */
  readonly asks?: boolean
}): Command | undefined => {
  const names = (c: Contact) => [plain(c.name), plain(c.name).split(" ")[0]!]
  const filler = new RegExp(`^(${small}|${plain(now.who.name)}) | (${small}|${plain(now.who.name)})$`)
  const all = plain(words)
  // Only the last thing said counts: "Looks good. Send it."
  let last = plain(words.split(/[.!?,;—]+/).filter((part) => plain(part) !== "" && !new RegExp(`^(${small}|${plain(now.who.name)})$`).test(plain(part))).at(-1) ?? "")
  while (filler.test(last)) last = last.replace(filler, "")

  if (now.asks === true) {
    if (isNo.test(all)) return { type: "no" }
    if (isYes.test(all)) return { type: "yes" }
  }
  if (now.busy && stop.test(last)) return { type: "stop" }
  if (bye.test(last) || words.split(/[.!?,;—]+/).some((part) => endCall.test(plain(part)))) return { type: "hangup" }
  const name = doubt.test(all) ? undefined : call.exec(last)?.at(-1)
  if (name === undefined) return undefined
  const found = /^(her|him|them|it|the new (one|bot))$/.test(name) ? now.newest : now.contacts.find((c) => names(c).includes(name))
  return found === undefined || found.id === now.who.id ? undefined : { type: "call", contactId: found.id }
}
