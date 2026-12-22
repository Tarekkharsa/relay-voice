// Relay's call widget: a face, its sound, and a few round buttons. Everything else is in T3 Code.
import { threadAddress, written } from "./words.js"

const parts = {}
/** Found once, because the window can move into its own floating window during a call. */
const $ = (id) => (parts[id] ??= document.getElementById(id))
const el = (tag, props = {}, ...children) => {
  const { attrs = {}, ...rest } = props
  const node = Object.assign(document.createElement(tag), rest)
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
  node.append(...children.filter((child) => child !== null && child !== undefined))
  return node
}

/** Show a thread in T3 Code. The Mac app opens it. A web page may not, so there it is one click. */
const openThread = (address) => {
  if (app) return app.postMessage({ open: address })
  say("It is ready. ", true, el("a", { href: address, textContent: "Open the thread in T3 Code" }))
}

const api = async (method, path, body) => {
  const response = await fetch(path, {
    method,
    headers: { "x-relay": "1", ...(body === undefined ? {} : { "content-type": "application/json" }) },
    body: body === undefined ? undefined : JSON.stringify(body)
  })
  const text = await response.text()
  const data = text === "" ? undefined : JSON.parse(text)
  if (!response.ok) throw new Error(data?.message ?? "Relay could not do that.")
  return data
}

let state = null
let current = localStorage.getItem("relay.contact") ?? "atlas"
/** The live call, or null: { contactId, you, bot, since, muted, working, … } */
let phone = null
/** The hold-to-talk exchange going on, or null: { contactId, you, bot, abort } */
let live = null

/** What the user chose about the look on this device. */
const prefs = { size: 1, replies: true, notify: true, done: true, ...JSON.parse(localStorage.getItem("relay.prefs") ?? "{}") }
const prefer = (change) => { Object.assign(prefs, change); localStorage.setItem("relay.prefs", JSON.stringify(prefs)); scale(); render() }

/** What the notice says now. */
let told = ""
/** The words that got no answer, so one press can send them again. */
let unsent = ""
/** The step that fixes a problem, when Relay can offer it as a button. */
const fix = (text) => {
  const button = (textContent, onclick) => el("button", { type: "button", className: "quiet", textContent, onclick: () => { say(""); onclick() } })
  if (/(connect|connected).*T3 Code|T3 Code.*(connect it again|not connected)/i.test(text)) return button("Connect", () => connect())
  if (/in the settings/i.test(text)) return button("Settings", () => show("settings"))
  const desk = threadAddress(person()?.desk?.link ?? "")
  if (/thread in T3 Code shows why/i.test(text) && desk) return button("Open the thread", () => openThread(desk))
  if (unsent && !phone) { const words = unsent; return button("Try again", () => exchange(words)) }
  return null
}
const say = (text, good = false, ...more) => {
  told = text
  const step = !good && text && state ? fix(text) : null
  $("notice").replaceChildren(el("span", {}, ...(good || !text ? [] : [el("b", { textContent: "That did not work. " })]), text, ...more), ...(step ? [step] : []),
    el("button", { type: "button", className: "x", textContent: "×", onclick: () => { say(""); if (state) render() }, attrs: { "aria-label": "Close this message" } }))
  $("notice").hidden = text === ""
  $("notice").classList.toggle("good", good)
  if (small) fit()
}
/** Good news that goes away by itself. */
const flash = (text) => {
  say(text, true)
  setTimeout(() => { if (told === text) { say(""); render() } }, 4000)
}
/** For the activity log. What the server refused or saw itself is there already. */
const trouble = (text) => { say(text); if (text) api("POST", "/api/journal", { text }).catch(() => {}) }
const attempt = async (work) => { try { await work() } catch (error) { trouble(error.message) } await refresh() }

/** The Mac app writes to the clipboard itself, because a page may do that only right after a click. */
const toClipboard = async (text) => { if (app) app.postMessage({ copy: text }); else await navigator.clipboard.writeText(text) }
const icons = {
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.500"/><path d="M5.500 15A1.500 1.500 0 0 1 4 13.500v-8A1.500 1.500 0 0 1 5.500 4h8A1.500 1.500 0 0 1 15 5.500"/>',
  done: '<path d="M5 12.500l4.500 4.500L19 7.500"/>',
  pin: '<path d="M9 4h6l-1 6 3.500 3.500h-11L10 10 9 4zM12 13.500V20"/>'
}
const icon = (name) => `<svg aria-hidden="true" viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${icons[name]}</svg>`
const copyButton = (text) => {
  const button = el("button", { type: "button", className: "tool", title: "Copy", innerHTML: icon("copy"), attrs: { "aria-label": "Copy" } })
  button.onclick = ({ currentTarget: pressed }) => toClipboard(text).then(() => {
    pressed.innerHTML = icon("done")
    pressed.classList.add("good")
    setTimeout(() => { pressed.innerHTML = icon("copy"); pressed.classList.remove("good") }, 1500)
  }, () => say("The browser did not allow copying. Select the text and copy it yourself."))
  return button
}

// ------------------------------------------------------------------------------------------- faces
const colours = ["#8f5bff", "#f79a1c", "#f2457c", "#1fc08d", "#3d8bff", "#f2603a"]
const bodies = [
  '<path d="M11 50C11 24 28 11 50 11S89 24 89 50V65Q89 87 66 87H34Q11 87 11 65Z"/>',
  '<path d="M13 57Q9 46 18 35L36 14Q50 1 64 14L82 35Q91 46 87 57L78 76Q74 86 62 86H38Q26 86 22 76Z"/>',
  '<path d="M50 15C67 -1 84 16 81 32C102 41 98 62 84 68Q84 94 55 87Q36 101 22 81Q0 73 11 51Q3 32 24 26Q30 5 50 15Z"/>',
  '<path d="M8 57C8 34 22 13 50 13S92 34 92 57Q93 80 78 82Q69 93 56 86Q43 97 29 85Q8 85 8 57Z"/>',
  '<path d="M14 41L17 11Q18 5 24 10L41 21H59L76 10Q82 5 83 11L86 41Q100 86 50 88Q0 86 14 41Z"/>',
  '<rect x="9" y="14" width="82" height="73" rx="25"/>'
]
const face = (index) => {
  const holder = el("span", { className: "face" })
  holder.innerHTML = `<svg aria-hidden="true" viewBox="0 0 100 100"><g fill="${colours[index % 6]}">${bodies[index % 6]}</g><g class="eyes" fill="#1b1622"><rect x="33" y="38" width="10" height="24" rx="5"/><rect x="57" y="38" width="10" height="24" rx="5"/></g></svg>`
  return holder
}

// ----------------------------------------------------------------------------------------- drawing
const drawn = {}
/** Redraw a part only when its data changed, so focus and open menus are never lost. */
const draw = (id, data, build, put = (part, nodes) => part.replaceChildren(...nodes)) => {
  const key = JSON.stringify(data)
  if (drawn[id] === key) return
  drawn[id] = key
  put($(id), build())
}
/**
 * Change only what is different, so nothing blinks while a bot talks and every word is a redraw. Only for parts whose
 * buttons do not hold on to their own node.
 */
const patch = (parent, nodes) => {
  const old = [...parent.childNodes]
  nodes.forEach((fresh, i) => {
    const node = old[i]
    if (!node) return parent.append(fresh)
    if (node.nodeName !== fresh.nodeName || node.className !== fresh.className) return node.replaceWith(fresh)
    if (node.nodeType === 3) { if (node.data !== fresh.data) node.data = fresh.data; return }
    for (const { name } of [...node.attributes]) if (!fresh.hasAttribute(name)) node.removeAttribute(name)
    for (const { name, value } of fresh.attributes) if (node.getAttribute(name) !== value) node.setAttribute(name, value)
    node.onclick = fresh.onclick
    node.ontoggle = fresh.ontoggle
    patch(node, [...fresh.childNodes])
  })
  for (const node of old.slice(nodes.length)) node.remove()
}
/** The bot that everybody has. It makes the others, and writes the morning brief. */
const main = () => state.contacts.find((c) => c.id === "atlas") ?? state.contacts[0]
const person = () => state.contacts.find((c) => c.id === current) ?? state.contacts[0]

/** The newest result the user has seen from each bot, on this device. */
const seen = JSON.parse(localStorage.getItem("relay.seen") ?? "{}")
const look = (id) => {
  const last = latest(id)?.at ?? ""
  if (seen[id] !== last && !document.hidden) { seen[id] = last; localStorage.setItem("relay.seen", JSON.stringify(seen)) }
}
const latest = (id) => state.talk[id]?.at(-1)
const isNew = (id) => id !== current && latest(id)?.kind !== undefined && latest(id).at > (seen[id] ?? "")


/** What the page in T3 Code's panel asked this small window to do, when this is that window: see `popOut`. */
const asks = (() => { try { return window.opener?.relayAsks } catch { return undefined } })()
/** Relay's own Mac app. Its window is this page, and it moves, sizes and hides the window for us. See `mac/Relay.swift`. */
const app = window.webkit?.messageHandlers?.relay
const small = asks !== undefined || app !== undefined
/**
 * Inside T3 Code's own browser panel. It is a plain Chromium without a brand. The panel belongs to one thread, so
 * from there Relay opens a small window of its own that stays above all of T3 Code.
 */
const inT3 = !small && navigator.userAgentData !== undefined && !navigator.userAgentData.brands.some(({ brand }) => /Google Chrome|Microsoft Edge|Brave|Opera|Vivaldi/.test(brand))
if (small) document.documentElement.className = `floating small${app ? " app" : ""}`
/** What is open under the widget: "bots", "said", "settings" or nothing. */
let panel = small ? null : "bots"
const show = (wanted) => {
  looking = null
  // The user decided, so Relay does not open or close the panel by itself any more in this conversation.
  byItself = false
  leftClosed = wanted === null
  whole = false
  if (state.t3.state === "ready") pass = null
  panel = wanted
  if ($("notice").classList.contains("good")) say("")
  render()
  fit()
}

/** Whether a reply opened the panel, and whether the user closed it. */
let byItself = false, leftClosed = false, quietSince = Date.now()
/** A reply is on its way to the user's ears, so show it too. */
const showReply = () => {
  quietSince = Date.now()
  if (!small || panel !== null || leftClosed || !prefs.replies) return
  panel = "said"
  byItself = true
}
/** Nothing more to read, and nobody talks: back to the small pill. */
const tuckAway = () => {
  if (phone || live || holding || playing.length || state.busy[current]) quietSince = Date.now()
  const last = turnsOf(person()).at(-1)
  if (!byItself || Date.now() - quietSince < 10_000 || last?.text.includes("\n") || $("sheet").matches(":hover") || $("words").value) return
  panel = null
  byItself = false
}

// --------------------------------------------------------------------------------------- needs you
/** Threads the user put aside on this device, by the id of what they wanted. */
let aside = JSON.parse(localStorage.getItem("relay.aside") ?? "[]")
const putAside = (ids) => { aside = ids; localStorage.setItem("relay.aside", JSON.stringify(ids)) }
/** The one on the card, and the one the user answers with the free voice. */
let shown = null, about = null
const needs = () => state.needs.filter((need) => !aside.includes(need.id) && (prefs.done || need.kind !== "done"))
const happened = { question: "has a question", approval: "needs your OK", failed: "did not work", done: "is done" }
const headline = (need) => need.kind === "brief" ? "Your morning brief" : need.kind === "change" ? need.title : `${need.title} ${happened[need.kind]}`
const answer = (need, value) => attempt(async () => {
  await api("POST", "/api/needs", { id: need.id, answer: value })
  if (need.kind !== "change") flash(`Sent. ${need.title} goes on.`)
  else await refresh()
})
/** In a call the bot starts with it. With the free voice, it is read aloud, and the next words are about it. */
const talkAbout = async (need) => {
  if (state.calls.state === "ready") {
    if (await popOut(need.id)) return
    await float()
    return dial(need.id)
  }
  about = need.id
  render()
  await preview(person().voice, person().speed, need.id)
}
const readBrief = (need) => { putAside([...aside, need.id]); choose("atlas"); show("said") }
/** The Mac shows a notice for each new thing, once. What waited before the first look is not new. */
const notify = () => {
  if (!app) return
  const before = localStorage.getItem("relay.told"), ids = needs().map(({ id }) => id)
  localStorage.setItem("relay.told", JSON.stringify(ids))
  if (before === null || !prefs.notify || phone) return
  for (const need of needs()) if (!JSON.parse(before).includes(need.id)) app.postMessage({ notify: { id: need.id, title: headline(need), text: need.text } })
}
/** The user clicked that notice. */
window.relayShow = (id) => { shown = id; about = null; if (state) show(null) }
const card = (need, at, count) => {
  const [question] = need.questions, free = state.calls.state !== "ready"
  const easy = !need.locked && need.questions.length === 1 && !question.several && question.options.length <= 4 ? question.options : []
  const open = need.address && el(app ? "button" : "a", { className: need.kind === "approval" || need.locked ? "main" : "quiet", textContent: "Open in T3 Code",
    ...(app ? { type: "button", onclick: () => openThread(need.address) } : { href: need.address }) })
  return [
    el("div", { className: "row" },
      el("b", { textContent: headline(need) }),
      count > 1 ? el("button", { type: "button", className: "plain", textContent: `${at + 1} of ${count} ›`, onclick: () => { shown = needs()[(at + 1) % count].id; about = null; render() }, attrs: { "aria-label": `Next of ${count}` } }) : null,
      el("button", { type: "button", className: "plain aside", textContent: "×", title: "Put aside", onclick: () => { putAside([...aside, need.id]); about = null; render() }, attrs: { "aria-label": "Put aside" } })),
    need.computer ? note(`On ${need.computer}`) : null,
    el("p", { textContent: need.text }),
    need.more ? el("details", {}, el("summary", { textContent: "What it is told" }), el("p", { textContent: need.more })) : null,
    need.questions.length > 1 ? note(`And ${need.questions.length - 1} more. Answer them all in one go.`) : null,
    easy.length ? el("div", { className: "options" }, ...easy.map((option) => el("button", { type: "button", className: need.kind === "change" && option.value === "yes" ? "main" : "quiet", textContent: option.label, title: option.description ?? "", onclick: () => answer(need, option.value) }))) : null,
    need.kind === "question" && need.locked ? note("This thread has more access than Relay, so answer it in T3 Code. Or choose Full access in the settings.") : null,
    about === need.id ? note("Hold the microphone and say what you want.") : null,
    el("div", { className: "options" },
      need.kind === "brief" ? el("button", { type: "button", className: "main", textContent: "Read it", onclick: () => readBrief(need) }) : null,
      need.kind === "brief" && state.voice.state === "ready" && !phone ? el("button", { type: "button", className: "quiet", textContent: "Listen", onclick: () => preview(person().voice, person().speed, need.id) }) : null,
      phone || ["brief", "change", "approval"].includes(need.kind) || about === need.id || (need.kind === "question" && need.locked) || (free && state.ears.state !== "ready") ? null
        : el("button", { type: "button", className: "main", textContent: need.kind === "question" ? "Answer by voice" : "Talk about it", onclick: () => talkAbout(need) }),
      open || null)
  ].filter(Boolean)
}

const render = () => {
  const who = person(), at = state.contacts.indexOf(who), works = state.t3.state === "ready", calls = state.calls.state === "ready"
  current = who.id
  if (panel === "said" || phone) look(who.id)
  draw("who", [at], () => [face(at)])
  $("app").style.setProperty("--bot", colours[at % 6])
  $("name").textContent = who.name
  $("status").textContent = told && floating && !small ? told // That window has no room for the notice itself.
    : holding ? "Listening…" : live ? "Thinking…" : phone ? "Calling…" : state.busy[who.id] ? `${state.busy[who.id]}…` : calls ? who.role : state.ears.state !== "ready" ? state.ears.text : state.voice.state === "starting" ? state.voice.text : about ? "Hold to answer" : "Hold to talk"
  $("app").classList.toggle("oncall", phone !== null && phone.since > 0)
  $("app").classList.toggle("busy", state.busy[who.id] !== undefined)
  const newer = state.update
  $("bots").classList.toggle("new", state.contacts.some((c) => isNew(c.id)))
  $("who").classList.toggle("new", state.contacts.some((c) => isNew(c.id)) || newer?.state === "ready")
  $("fresh").hidden = !newer
  if (newer) draw("fresh", newer, () => newer.state === "installing" ? [el("span", { textContent: `Getting Relay ${newer.version}. It comes back by itself.` })]
    : [el("span", { textContent: newer.state === "failed" ? "The update did not work. You can also run “relay update” in a terminal." : `Relay ${newer.version} is ready` }),
      el("button", { type: "button", className: "main", textContent: newer.state === "failed" ? "Try again" : "Update", onclick: () => attempt(() => api("POST", "/api/update")) })])
  $("call").hidden = !calls && !phone
  $("call").classList.toggle("end", phone !== null)
  $("call").setAttribute("aria-label", phone ? "Hang up" : `Call ${who.name}`)
  $("call").title = phone ? "Hang up" : `Call ${who.name}`
  $("mic").hidden = calls && !phone
  $("mic").classList.toggle("talk", !calls && !phone)
  $("mic").classList.toggle("muted", phone?.muted ?? false)
  $("mic").title = !phone ? "Hold to talk" : phone.muted ? "Unmute" : "Mute"
  $("mic").setAttribute("aria-label", $("mic").title)
  draw("setup", [!works && pass], () => !works && pass
    ? [pass.code ? el("span", {}, "Your sign-in code is ", el("b", { textContent: pass.code }), ". Paste it in T3 Code, choose Auto or Full access, then press Approve.")
      : el("span", { textContent: "T3 Code asks for a sign-in code. In T3 Code on this computer, choose Settings → Sharing & access → Create link, and copy the code." }), openT3(pass)]
    : [el("span", { textContent: "Your bots work in T3 Code" }), el("button", { type: "button", className: "main", textContent: "Connect", onclick: () => connect() })])
  $("setup").hidden = works || phone !== null || (floating !== null && !small)
  // One card, only while nothing else is going on. In the small window it makes room for an open panel.
  const waiting = needs(), turn = Math.max(0, waiting.findIndex(({ id }) => id === shown)), need = waiting[turn]
  $("needs").hidden = !need || !works || (small && panel !== null && panel !== "said") || (floating !== null && !small)
  if (!$("needs").hidden) draw("needs", [need, turn, waiting.length, about, state.calls.state, state.ears.state, state.voice.state, phone !== null], () => card(need, turn, waiting.length))
  if (need && $("needs").hidden && !phone && !live && !holding && !told && !state.busy[who.id]) $("status").textContent = headline(need)
  $("sheet").hidden = panel === null
  $("who").setAttribute("aria-expanded", String(panel !== null))
  for (const [button, name] of [["bots", "bots"], ["chat", "said"], ["gear", "settings"]]) $(button).setAttribute("aria-pressed", String(panel === name))
  $("title").textContent = { bots: "Bots", said: who.name, settings: "Settings" }[panel] ?? ""
  $("status").title = $("status").textContent
  document.documentElement.classList.toggle("away", out)
  $("write").hidden = panel !== "said" || !works
  $("words").placeholder = `Write to ${who.name}…`
  if (panel) {
    draw("panel", [panel, ...panels[panel].data(who, works, calls)], () => panels[panel].build(who, works, calls).filter(Boolean), panel === "settings" || drawnPanel !== panel ? undefined : patch)
  }
  drawnPanel = panel
  const full = small ? fit() : $("panel").scrollHeight > $("panel").clientHeight + 1
  // A new reply is read from its first line. It is the same reply while it only gets longer.
  const last = panel === "said" ? $("panel").querySelector(".talk > :last-child") : null
  if (!last || !full) return
  const words = (last.querySelector(".spoken") ?? last).textContent, goesOn = readFrom !== "" && (words.startsWith(readFrom) || readFrom.startsWith(words))
  readFrom = words
  if (!goesOn) $("panel").scrollTop = last.offsetTop - $("panel").offsetTop - 6
}

/** The words of the reply that the user reads now, and the panel on the screen. */
let readFrom = "", drawnPanel = null
const panels = {
  bots: {
    data: () => [state.contacts.map((c) => [c.id, c.name, c.role, isNew(c.id)]), current, state.busy, floating !== null, phone !== null],
    build: () => [
      ...state.contacts.map((c, i) =>
        el("button", { type: "button", className: `bot${state.busy[c.id] ? " busy" : ""}`, onclick: () => choose(c.id), attrs: { "aria-current": String(c.id === current) } },
          face(i), el("span", {}, el("b", { textContent: c.name }), el("small", { textContent: state.busy[c.id] ? `${state.busy[c.id]}…` : isNew(c.id) ? "Has a new result" : c.role })), isNew(c.id) ? el("i") : null)),
      el("div", { className: "row ends" }, el("small", { textContent: `Need another one? Ask ${main().name}.` }), small && !phone ? link("Hide Relay", hide) : null),
      touch || floating || inT3 ? null : el("button", { type: "button", className: "plain", textContent: "Use on phone", onclick: carry })
    ]
  },
  said: {
    data: (who, works, calls) => [who.id, turnsOf(who), who.desk?.link, state.busy[who.id], calls, pins, whole],
    build: (who, works, calls) => {
      const turns = turnsOf(who), last = turns.findLastIndex(({ from }) => from === "you"), from = whole ? 0 : Math.max(0, last === -1 ? turns.length - 2 : last), desk = threadAddress(who.desk?.link ?? ""), doing = state.busy[who.id]
      return [
        ...pins.map(pinned),
        from > 0 ? el("button", { type: "button", className: "plain", textContent: "Show earlier", onclick: () => { whole = true; byItself = false; render() } }) : null,
        turns.length === 0 ? el("p", { textContent: `${calls ? "Call" : "Hold the microphone"} and say: “${who === main() ? "What needs my attention?" : "Hi, what can you do?"}”` })
          : el("div", { className: "talk" }, ...turns.slice(from).map((turn) => turn.from === "you" ? el("p", { className: "you", textContent: turn.text, attrs: { "data-at": turn.at } }) : reply(who, turn))),
        doing ? el("div", { className: "work" },
          /OK in T3 Code/.test(doing) && desk ? el("button", { type: "button", className: "chip asks", textContent: doing, onclick: () => openThread(desk) }) : el("span", { className: "chip", textContent: `${doing}…` }),
          el("button", { type: "button", className: "plain", textContent: "Stop", onclick: () => attempt(() => api("POST", `/api/contacts/${who.id}/stop`)) })) : null
      ]
    }
  },
  settings: {
    // Only what is shown, so a bot at work never empties a half-typed key.
    data: (who, works) => [who.id, who.name, who.voice, who.speed, works, state.calls, state.key, ticket, pass, state.t3.access, tab(), floating && !small && told, state.computers, state.morning, prefs, journal, tools, wish, state.busy.atlas !== undefined],
    build: (who, works) => settings(who, works, tab())
  }
}
// ------------------------------------------------------------------------------------------ what was said
/** Show everything, not only the last question and its answer. */
let whole = false
/**
 * One entry for each time somebody spoke. A written result says more than the short words the voice made of it, so it
 * takes their place. Only a question the voice added stays.
 */
const turnsOf = (who) => {
  const turns = [], talk = state.talk[who.id] ?? []
  const add = ({ at, from, kind, text }) => {
    const last = turns.at(-1)
    if (last?.from !== from) return turns.push({ from, text, at, written: kind !== undefined })
    if (kind !== undefined) {
      if (!last.written && last.text.length < 80) turns.pop() // "On it."
      return turns.push({ from, text, at, written: true })
    }
    if (last.written) last.asks = /[^.!?]*\?\s*$/.exec(text)?.[0].trim() ?? last.asks
    else last.text += ` ${text}`
  }
  talk.forEach(add)
  // Words of this moment, until Relay has saved them.
  const now = phone?.contactId === who.id ? phone : live?.contactId === who.id ? live : {}
  for (const from of ["you", "bot"]) {
    const text = now[from]?.trim()
    if (text && !talk.slice(-5).some((m) => m.from === from && m.text === text)) add({ from, text, at: `now-${from}` })
  }
  return turns
}
const linkTo = (label, address) => {
  const thread = threadAddress(address), props = { textContent: label, href: thread ?? address }
  if (!app) return el("a", { ...props, ...(thread ? {} : { target: "_blank", rel: "noreferrer" }) })
  return el("a", { ...props, onclick: (event) => { event.preventDefault(); app.postMessage(thread ? { open: thread } : { link: address }) } })
}
const block = (node, text) => el("div", { className: "block" }, node, copyButton(text))
/** The spoken words first, then the details under a line. */
const body = (text) => {
  const [spoken] = text.split(/\n\s*\n/), rest = text.slice(spoken.length).trim(), show = (text) => written(text, { block, link: linkTo })
  return [el("div", { className: "spoken" }, ...show(spoken)), ...(rest === "" ? [] : [el("div", { className: "detail" }, ...show(rest))])]
}
let pins = JSON.parse(localStorage.getItem("relay.pins") ?? "[]")
const keepPins = (next) => { pins = next; localStorage.setItem("relay.pins", JSON.stringify(pins)); render() }
const pinButton = (who, turn) => {
  const on = pins.some(({ at }) => at === turn.at)
  return el("button", { type: "button", className: "tool", title: on ? "Unpin" : "Keep at the top", innerHTML: icon("pin"), attrs: { "aria-label": on ? "Unpin" : "Keep at the top", "aria-pressed": String(on) },
    onclick: () => keepPins(on ? pins.filter(({ at }) => at !== turn.at) : [...pins, { at: turn.at, name: who.name, text: turn.text }].slice(-8)) })
}
const reply = (who, turn) => el("div", { className: "reply", attrs: { "data-at": turn.at } }, ...body(turn.text), turn.asks ? el("p", { textContent: turn.asks }) : null,
  turn.at.startsWith("now-") ? null : el("div", { className: "tools" }, copyButton(turn.text), pinButton(who, turn)))
const pinned = (pin) => el("details", { className: "pin", open: opened.has(pin.at), ontoggle: (event) => { opened[event.target.open ? "add" : "delete"](pin.at); if (small) fit() } },
  el("summary", {}, el("span", { innerHTML: icon("pin") }), el("span", { textContent: `${pin.name}: ${pin.text.split("\n")[0].replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`#]+/g, "")}` })),
  ...body(pin.text), el("div", { className: "tools" }, copyButton(pin.text), el("button", { type: "button", className: "plain", textContent: "Unpin", onclick: () => keepPins(pins.filter(({ at }) => at !== pin.at)) })))
const tab = () => looking ?? state.calls.way ?? "local"

const link = (textContent, onclick) => el("button", { type: "button", className: "plain", textContent, onclick })
const note = (...words) => el("small", {}, ...words)
/** The way of talking the user is looking at. It counts only once it is turned on. */
let looking = null
/**
 * The way to T3 Code's page, for a user who needs a code there. Only the click itself may copy in Safari. The page opens
 * next to this one, so the code stays readable. Inside T3 Code it takes this one's place, so there the copy comes first.
 */
const openT3 = ({ url, code }) =>
  el("a", { className: "main", href: url, target: inT3 ? "" : "_blank", textContent: code ? "Copy code and open T3 Code" : "Open T3 Code",
    onclick: async (event) => {
      if (!code) return
      if (inT3) event.preventDefault()
      const copied = await (navigator.clipboard?.writeText(code) ?? Promise.reject()).then(() => true, () => false)
      if (!inT3) return
      if (copied) return location.assign(url)
      code = undefined // The next click only opens the page.
      say("Copy the code above yourself first. Then press the button again.")
    } })
/** T3 Code's page and the code to paste there, while the user connects or gives the bots more access. */
let pass = null
const connect = (access) => attempt(async () => {
  say("")
  const { browser, url, code } = await api("POST", "/api/t3", { ...(access ? { access } : {}), ...(app ? { inBrowser: true } : {}) })
  pass = url ? { url, code } : null
  if (pass && access) unfolded = "T3 Code"
  if (!browser) return
  await goOnInBrowser({ to: "t3", ...(access ? { access } : {}) })
})
/** Signing in and pasting a key belong in the real browser. Relay's page there takes the step by itself. */
const goOnInBrowser = async (step) => {
  await api("POST", "/api/go-on", step)
  app.postMessage({ browser: true })
  say("Go on in your browser.", true)
}
const levels = { "approval-required": "Ask first", "auto-accept-edits": "Edit files", auto: "Auto", "full-access": "Full access" }
const access = () => {
  const now = pass ? "full-access" : state.t3.access
  const choice = el("select", { onchange: async () => { pass = null; await connect(choice.value); choice.value = pass ? "full-access" : state.t3.access } },
    ...Object.entries(levels).filter(([id]) => id === now || id === "auto" || id === "full-access").map(([value, textContent]) => el("option", { value, textContent })))
  choice.value = now
  const weak = state.computers.filter(({ access }) => access !== "full-access")
  return [
    el("label", { className: "row" }, el("span", { textContent: "Access" }), choice),
    now === "full-access" ? note("With full access, your bots can write to and stop every thread, link computers, and run commands without asking. They also read web pages, so choose it only if you accept that risk.")
      : note("Your bots cannot write to threads that have full access."),
    ...(!pass ? [] : [
      note("T3 Code has to allow this once. Paste this code there: ", el("b", { textContent: pass.code ?? "" }), ", choose ", el("b", { textContent: "Full access" }), ", then press Approve."),
      openT3(pass)]),
    ...state.computers.map(({ access, awake, name }) => el("div", { className: "row" }, el("span", { textContent: name }), el("small", { textContent: awake ? levels[access] ?? access : "Not reachable" }))),
    // T3 Code takes the lower of the two, so both must be high enough.
    weak.length ? note(`On ${weak.map(({ name }) => name).join(" and ")}, your bots cannot write to threads that you started. Both need Full access: “Access” above, and the link. For the link, open T3 Code on this computer → Settings → Environments → Linked environments. Press Link, choose the same computer again and then Full access.`) : null
  ]
}
/** OpenAI's page and the code to type there, while the user signs in for the ChatGPT way. */
let ticket = null
const pick = (way) => {
  looking = way
  ticket = null
  say("")
  const { calls, key } = state
  if (way === "openai" && calls.way !== way && key) return turnOn(way)
  render()
}
const turnOn = (way, choice = {}) => attempt(async () => {
  say("")
  const { account, url, code } = await api("POST", "/api/live", { way, ...choice })
  ticket = account ? { account } : null
  if (!url) return
  if (app) return goOnInBrowser({ to: way })
  ticket = { url, code, copied: await navigator.clipboard.writeText(code).then(() => true, () => false) }
})
const ways = {
  local: {
    label: "Free",
    build: (on) => [
      note("Runs on this computer and costs nothing. Hold the microphone to talk."),
      on ? null : el("button", { type: "button", className: "main", textContent: "Turn off live calls", onclick: () => attempt(() => api("DELETE", "/api/live")) })]
  },
  chatgpt: {
    label: "ChatGPT",
    build: (on) => {
      if (on) return [note(`Live calls on ${state.calls.text}, through your Codex. Experimental.`)]
      if (ticket?.account) return [
        note("Your Codex is signed in as ", el("b", { textContent: ticket.account }), ". Calls count toward that plan. For another account, sign in to Codex with it first."),
        el("button", { type: "button", className: "main", textContent: "Use this account", onclick: () => turnOn("chatgpt", { account: ticket.account }) })]
      if (ticket) return [
        note(ticket.copied ? "Code copied: " : "Type this code there: ", el("b", { textContent: ticket.code }), ". Sign in with the account that should pay. If the code is refused, allow device codes in ChatGPT → Settings → Security."),
        el("a", { className: "main", href: ticket.url, target: "_blank", rel: "noreferrer", textContent: "Open ChatGPT" })]
      return [
        note("Live calls on the plan your Codex is signed in with. Experimental: OpenAI has not said if other apps may do this."),
        el("button", { type: "button", className: "main", textContent: "Use my ChatGPT plan", onclick: () => turnOn("chatgpt") })]
    }
  },
  openai: {
    label: "API key",
    build: (on) => {
      if (on) return [note(`Live calls on ${state.calls.text}, about $0.05 a minute. `, link("Remove key", () => confirm("Remove the key from Relay? It keeps working at OpenAI.") && attempt(async () => { looking = null; await api("DELETE", "/api/live/key") })))]
      // The Mac app's small window cannot paste.
      if (app) return [note("Live calls, about $0.05 a minute, billed by OpenAI. Add your key once, in the browser."), el("button", { type: "button", className: "main", textContent: "Add my key", onclick: () => attempt(() => goOnInBrowser({ to: "openai" })) })]
      const key = el("input", { type: "password", placeholder: "sk-…", required: true, autocomplete: "off", spellcheck: false, attrs: { "aria-label": "OpenAI API key" } })
      return [
        el("form", { className: "row", onsubmit: (e) => { e.preventDefault(); turnOn("openai", { key: key.value }) } }, key, el("button", { className: "main", textContent: "Save" })),
        note("Live calls, about $0.05 a minute, billed by OpenAI. Only your own Relay keeps the key. ", el("a", { href: "https://platform.openai.com/api-keys", target: "_blank", rel: "noreferrer", textContent: "Get a key" }))]
    }
  }
}
/** The pins that are open, and the one open fold in the settings. */
const opened = new Set()
let unfolded = null
const fold = (name, now, ...inside) => el("details", { className: "fold", open: unfolded === name, attrs: { "data-name": name } },
  // Not left to the browser: it tells about it only a moment later, and a redraw in between would close it again.
  el("summary", { onclick: (event) => {
    event.preventDefault()
    unfolded = event.currentTarget.parentElement.open ? null : name
    for (const other of $("panel").querySelectorAll(".fold")) other.open = other.dataset.name === unfolded
    if (unfolded === "Activity") readJournal()
    if (unfolded === "Integrations") readTools()
    if (small) fit()
  } }, el("span", { textContent: name }), el("small", { textContent: now })), ...inside.filter(Boolean))
const pickOne = (label, now, choices, onpick) => {
  const choice = el("select", { onchange: () => onpick(choice.value) }, ...Object.entries(choices).map(([value, textContent]) => el("option", { value, textContent })))
  choice.value = String(now)
  return el("label", { className: "row" }, el("span", { textContent: label }), choice)
}
const tick = (label, on, onpick) => el("label", { className: "row tick" }, el("span", { textContent: label }), el("input", { type: "checkbox", checked: on, onchange: (event) => onpick(event.target.checked) }))
const mornings = () => {
  const { at, on, weekends } = state.morning, change = (value) => attempt(() => api("PATCH", "/api/morning", value))
  return fold("Morning brief", on ? at : "Off",
    note(`${main().name} looks at your threads, and at your mail, chat and calendar when it can reach them. It uses your Claude or ChatGPT plan once a day.`),
    tick("Every morning", on, (on) => change({ on })),
    on ? el("label", { className: "row" }, el("span", { textContent: "Time" }), el("input", { type: "time", value: at, required: true, onchange: (event) => event.target.value && change({ at: event.target.value }) })) : null,
    on ? tick("Also on weekends", weekends, (weekends) => change({ weekends })) : null,
    el("button", { type: "button", className: "quiet", textContent: "Make one now", disabled: state.busy.atlas !== undefined, onclick: () => attempt(async () => { await api("POST", "/api/morning"); flash(`${main().name} is on it. A card shows when it is ready.`) }) }))
}
const looks = () => fold("Look and notices", "",
  touch || (small && !app) ? null : pickOne("Size", prefs.size, { 0.9: "Tiny", 1: "Small", 1.15: "Medium", 1.3: "Large" }, (size) => prefer({ size: Number(size) })),
  small ? tick("Show replies while the bot talks", prefs.replies, (replies) => prefer({ replies })) : null,
  app ? tick("Notify me when a thread needs me", prefs.notify, (notify) => prefer({ notify })) : null,
  tick("Tell me when long work is done", prefs.done, (done) => prefer({ done })))
/** What the bots can use besides T3 Code, read while the user looks at it. `null` until then. */
let tools = null
/** The change that waits until T3 Code gives Relay full access: { id, reach }. */
let wish = null
const readTools = async () => {
  const found = await api("GET", "/api/integrations").catch((error) => { if (tools === null) say(error.message); return tools ?? [] })
  // T3 Code allowed it on its own page, and Relay then made the change.
  if (wish && found?.some(({ id, reach }) => id === wish.id && reach === wish.reach)) wish = pass = null
  tools = found
  render()
}
const reachOut = (id, reach) => attempt(async () => {
  wish = null
  if (!(await api("PATCH", `/api/integrations/${encodeURIComponent(id)}`, { reach })).done) wish = { id, reach }
  await readTools()
})
const allowTools = () => attempt(async () => {
  const { browser, url, code } = await api("POST", "/api/t3", { tools: true, ...(app ? { inBrowser: true } : {}) })
  pass = url ? { url, code } : null
  if (browser) await goOnInBrowser({ to: "t3", tools: true })
  await readTools()
})
const getScreen = () => attempt(async () => {
  const work = api("POST", "/api/screen")
  await readTools()
  await work.finally(readTools)
})
const tool = (name, { id, reach, state: is }, choices, ...inside) => {
  let control = null
  if (choices && is === "ready") {
    control = Object.keys(choices).length > 2
      ? el("select", { onchange: () => reachOut(id, control.value) }, ...Object.entries(choices).map(([value, textContent]) => el("option", { value, textContent })))
      : el("input", { type: "checkbox", checked: reach !== "off", onchange: () => reachOut(id, control.checked ? "on" : "off") })
    if (control.tagName === "SELECT") control.value = reach
    control.setAttribute("aria-label", name)
  }
  return el("div", { className: "item" }, el("div", { className: "row" }, el("b", { textContent: name }), control ?? el("small", { textContent: { missing: "Not installed", installing: "Installing…", failed: "Not installed", impossible: "Not for this computer", unknown: "Not sure" }[is] ?? "On" })),
    ...inside.filter(Boolean))
}
/** T3 Code changes tools only for a sign-in with full access, so the user allows that once. */
const permit = () => !wish ? [] : [el("div", { className: "item ask" },
  pass ? note("Paste this code in T3 Code: ", el("b", { textContent: pass.code ?? "" }), ", choose ", el("b", { textContent: "Full access" }), ", then press Approve.")
    : note("To change tools, Relay needs full access in T3 Code, once. Your bots stay at ", el("b", { textContent: levels[state.t3.access] }), "."),
  pass ? openT3(pass) : el("button", { type: "button", className: "main", textContent: "Allow it", onclick: allowTools }))]
const site = (textContent, href) => el("a", { className: "quiet", href, target: "_blank", rel: "noreferrer", textContent, ...(app ? { onclick: (event) => { event.preventDefault(); app.postMessage({ link: href }) } } : {}) })
const tryScreen = () => { show("said"); exchange("Take a screenshot of the window in front, and tell me in one sentence what you see. If something is not allowed, tell me exactly what to turn on.") }
const tryChrome = () => { show("said"); exchange("Do you have the Claude in Chrome tools? If yes, open an empty tab with them, close it again, and tell me in one sentence whether it worked. If not, say what is missing.") }
const macSays = ({ see, use }) => {
  if (see && use) return null
  const both = [use ? "" : "Accessibility", see ? "" : "Screen Recording"].filter(Boolean).join(" and ")
  return note(...(see === undefined ? [] : [el("b", { textContent: "macOS blocks it. " })]), `In System Settings → Privacy & Security, turn on T3 Code under ${both}. Then press “Try it”.`)
}
const known = {
  screen: (it) => tool("Your screen", it, { off: "Off", look: "Look only", act: "Look and use" },
    note(`${it.reach === "act" ? "Bots can click and type in every app here." : "Bots can look at your apps when you ask."} What they see goes to Claude or ChatGPT.`),
    it.state === "ready" && it.reach !== "off" && it.allowed ? macSays(it.allowed) : null,
    it.state === "missing" || it.state === "failed" ? el("div", { className: "options" }, el("button", { type: "button", className: "main", textContent: it.state === "failed" ? "Try again" : "Install", onclick: getScreen }), site("What is it? 5 MB", "https://github.com/vercel-labs/agent-desktop")) : null,
    it.state !== "ready" ? null : note(`Installed: agent-desktop ${it.version ?? ""} · `, link("Remove", () => confirm("Remove agent-desktop from this computer?") && attempt(async () => { await api("DELETE", "/api/screen"); await readTools() }))),
    it.state !== "ready" || it.reach === "off" ? null : el("button", { type: "button", className: "quiet", textContent: "Try it", disabled: live !== null || phone !== null, onclick: tryScreen })),
  codex: (it) => tool("Codex computer use", it, { off: "Off", on: "On" },
    note("OpenAI's own way to click and type in Mac apps. Only for bots on ChatGPT."),
    it.state === "ready" ? (it.reach === "off" ? note("Installed.") : note("Installed. “Look only” does not count for this one: it can click too."))
      : note(it.app ? `${it.app} is installed, but not this part of it. Get it there: Settings → Computer use.` : "It comes with the ChatGPT app: Settings → Computer use."),
    it.state === "ready" ? null : site("What is it?", "https://learn.chatgpt.com/docs/computer-use")),
  chrome: (it) => tool("Claude in Chrome", it, null,
    note("Pages where you are signed in, in your own browser. Only for bots on Claude."),
    it.state === "ready" ? note("Installed. To turn it off, switch off the Claude extension in your browser.")
      : it.state === "unknown" ? note(`${it.app} is installed. macOS does not let Relay look inside it, so Relay cannot see whether the Claude extension is there.`)
      : note(it.app ? `${it.app} is installed. The Claude extension is still missing. It is not the same as the Claude app.` : "Needs Google Chrome and the Claude extension."),
    it.state === "ready" ? null : el("div", { className: "options" },
      ...(it.state === "unknown" ? [el("button", { type: "button", className: "quiet", textContent: "Try it", disabled: live !== null || phone !== null, onclick: tryChrome })] : []),
      site("Get the extension", "https://claude.ai/chrome"))),
  apps: (it) => tool("Your apps", it, { off: "Off", on: "On" },
    note("Mail, calendar, chat and more, through Executor."),
    it.state === "ready" ? note("Installed. Type “executor” in a terminal to choose the apps and what needs your OK.") : note("To install it, paste this in a terminal:"),
    it.state === "ready" ? null : el("div", { className: "block" }, el("code", { textContent: getExecutor }), copyButton(getExecutor)),
    it.state === "ready" ? null : site("What is Executor?", "https://executor.sh"))
}
const getExecutor = "curl -fsSL https://executor.sh/docs/install.sh | sh"
const integrations = () => {
  const others = tools?.filter(({ id }) => id.startsWith("server:")) ?? [], count = tools?.filter(({ reach, state }) => state === "ready" && reach !== "off").length
  return fold("Integrations", tools ? `${count} on` : "",
    ...permit(),
    ...(tools ?? []).filter(({ id }) => known[id]).map((it) => known[it.id](it)),
    others.length ? el("div", { className: "item" }, el("b", { textContent: "From T3 Code" }), ...others.map(({ id, reach }) => tick(id.slice(7), reach !== "off", (on) => reachOut(id, on ? "on" : "off")))) : null,
    tools ? note("Only for your Relay bots, from their next task. Add more in T3 Code → Settings → Tools.") : note("Looking…"))
}
/** The activity log, newest first, read only when the user opens it. */
let journal = null
const readJournal = async () => { journal = (await api("GET", "/api/journal").catch(() => [])).slice(-60).reverse(); render() }
const lasted = (seconds) => seconds === undefined ? "" : seconds < 90 ? ` · ${seconds} s` : ` · ${Math.round(seconds / 60)} min`
const activity = () => fold("Activity", "",
  note(`What happened, how long it took and what failed. It stays on this computer, without the words you say. You can also ask ${main().name}: “What went wrong in Relay today?”`),
  journal?.length ? el("div", { className: "log" }, ...journal.map(({ about, at, change, kind, seconds, text }) => el("div", { className: kind === "problem" ? "bad" : "" },
    el("small", { textContent: new Date(at).toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) }), el("span", {}, `${text}${about ? `: ${about}` : ""}${lasted(seconds)}`, change ? el("button", { type: "button", className: "plain", textContent: "Undo", onclick: () => attempt(async () => { await api("POST", `/api/changes/${change}/undo`); await refresh(); await readJournal() }) }) : null)))) : journal ? note("Nothing yet.") : null,
  journal?.length ? el("button", { type: "button", className: "quiet", textContent: "Copy a report", title: "Without the names of your threads",
    onclick: () => toClipboard([`Relay ${state.version}, ${app ? "Mac app" : small ? "T3 Code" : "browser"}`, ...journal.map(({ at, seconds, text }) => `${at} ${text}${lasted(seconds)}`)].join("\n")).then(() => flash("Copied to clipboard. Read it before you share it."), () => say("The browser did not allow copying.")) }) : null)
const settings = (who, works, now) => {
  const { way = "local", state: ready } = state.calls, on = now === way && (way === "local" || ready === "ready"), live = way !== "local" && ready === "ready"
  const change = (value) => attempt(() => api("PATCH", `/api/contacts/${who.id}`, value))
  // A live voice follows words, not a number.
  const times = (speed) => live ? (state.paces.find(({ upTo }) => speed <= upTo) ?? state.paces.at(-1)).label : `${Number(speed).toFixed(2)}×`
  const shown = el("output", { textContent: times(who.speed) })
  const speed = el("input", {
    type: "range", min: 0.7, max: 1.6, step: 0.05, value: who.speed,
    oninput: () => { shown.textContent = times(speed.value) },
    onchange: () => { change({ speed: Number(speed.value) }); if (!live) preview(who.voice, speed.value) }
  })
  const voice = el("select", { onchange: () => { change({ voice: voice.value }); if (!live) preview(voice.value, who.speed) } }, ...state.voices.map((v) => el("option", { value: v.id, textContent: v.label })))
  voice.value = who.voice
  return [
    el("div", { className: "tabs", attrs: { role: "group", "aria-label": "How you talk" } }, ...Object.entries(ways).map(([id, { label }]) =>
      el("button", { type: "button", textContent: label, onclick: () => pick(id), attrs: { "aria-pressed": String(id === now) } }))),
    ...(now === way && way !== "local" && ready === "failed" ? [note(`${state.calls.text}.`)] : []),
    floating && !small && told ? el("small", { className: $("notice").classList.contains("good") ? "good" : "bad", textContent: told }) : null,
    ...ways[now].build(on),
    el("hr"),
    live && way === "chatgpt" ? null : el("label", { className: "row" }, el("span", { textContent: "Voice" }), voice),
    el("label", { className: "row" }, el("span", { textContent: "Speed" }), speed, shown),
    ...(works ? [fold("T3 Code", levels[state.t3.access], ...access(), link("Disconnect T3 Code", () => confirm("Disconnect T3 Code? Your bots keep their threads but can only talk.") && attempt(() => api("DELETE", "/api/t3")))), integrations(), mornings()] : []),
    looks(),
    activity(),
    el("div", { className: "row ends" },
      !works && app ? link("Connect T3 Code", () => connect()) : null,
      who === main() ? null : link(`Remove ${who.name}`, () => confirm(`Remove ${who.name}? You can undo it under Activity.`) && attempt(() => api("DELETE", `/api/contacts/${who.id}`))),
      el("small", { textContent: `Relay ${state.version}` }))
  ]
}

/** The last moments of sound, newest on the right. Bright is the bot, faint is you. */
const bars = [...document.querySelectorAll("#wave i")]
let sound = bars.map(() => [0, false])
const drawWave = (loud, bot) => {
  sound = [...sound.slice(1), [loud, bot]]
  sound.forEach(([size, bot], i) => { bars[i].style.height = `${Math.max(2, Math.min(1, size) * 20)}px`; bars[i].style.opacity = bot ? 1 : 0.4 })
}

/** The version this page belongs to, and how many times in a row Relay did not answer. */
let version, missed = 0
/** Never in the middle of something. The floating window of a web page would close. */
const mayReload = () => !phone && !live && !holding && !pass && !ticket && (small || !floating) && !document.querySelector("input[type=password]")?.value && !$("words").value
const refresh = async () => {
  try {
    const before = state?.t3
    state = await api("GET", "/api/state")
    if (missed) say("")
    missed = 0
    if (aside.some((id) => !state.needs.some((need) => need.id === id))) putAside(aside.filter((id) => state.needs.some((need) => need.id === id)))
    if (about && !state.needs.some((need) => need.id === about)) about = null
    app?.postMessage({ waiting: needs().length })
    notify()
    tuckAway()
    version ??= state.version
    if (version !== state.version && mayReload()) return location.reload()
    // The user approved it on T3 Code's page, which was another tab or another browser.
    if (before && (before.state !== state.t3.state || before.access !== state.t3.access)) {
      pass = null
      if ($("notice").classList.contains("good")) say("")
    }
    if (inT3) await findPill()
    render()
    if (panel === "settings" && unfolded === "Integrations") readTools()
  } catch (error) {
    missed++
    // An update takes a few seconds, so one missed answer says nothing.
    if (state?.update?.state === "installing") say("Relay is updating. It comes back in a moment.", true)
    else if (missed > 1 || !state) say("Relay is not running. If it does not come back by itself, run this in a terminal: relay start")
    if (!(error instanceof TypeError)) console.error(error)
  }
}

const choose = (id) => {
  if (id === current) return
  hush()
  current = id
  localStorage.setItem("relay.contact", id)
  say("")
  render()
  if (phone) dial() // Choosing someone during a call moves the call to them.
}

// --------------------------------------------------------------------------------- other places to use it
/** A phone or tablet, where a code to scan makes no sense. */
const touch = matchMedia("(hover: none) and (pointer: coarse)").matches
const carry = () => attempt(async () => {
  const { url, code } = await api("POST", "/api/phone")
  const picture = el("div", { className: "code" })
  picture.innerHTML = code // SVG drawn by Relay itself
  $("phone").replaceChildren(
    el("h2", { textContent: "Scan this with your phone" }), picture,
    el("a", { href: url, textContent: url.replace("https://", "") }),
    el("p", { textContent: "Then tap Share → Add to Home Screen. Your phone needs Tailscale, signed in as you." }),
    el("form", { method: "dialog" }, el("button", { className: "quiet", textContent: "Close" })))
  $("phone").showModal()
})
/** The widget in its own small window above all others, such as T3 Code. The page behind it must stay open. */
let floating = small ? window : null
const size = { width: 280, height: 44 }
/** The Mac app's pill is only this wide while nothing is open under it. */
const narrow = 184
/**
 * The same idea inside T3 Code, whose desktop app lets a page open a small window without a frame, above the app. There
 * is only one, whichever thread asks: it holds a lock while it is open, and every Relay page reaches it over a channel.
 */
let out = false
const pill = new BroadcastChannel("relay")
const findPill = async () => { out = inT3 && (await navigator.locks.query()).held.some(({ name }) => name === "relay.pill") }
const popOut = async (from, dial = true) => {
  if (!inT3) return false
  await findPill()
  const ask = { id: current, from, dial }
  if (out) { pill.postMessage(ask); return true }
  window.relayAsks = ask
  // Where the user left it, but always on this screen: the other one may be unplugged by now.
  const { availLeft: x, availTop: y, availWidth, availHeight } = screen
  const spot = JSON.parse(localStorage.getItem("relay.spot") ?? "null") ?? [Infinity, y + 72]
  const left = Math.max(x, Math.min(spot[0], x + availWidth - 304)), top = Math.max(y, Math.min(spot[1], y + availHeight - 120))
  out = window.open("/", "relay", `popup,width=${size.width},height=${size.height},left=${left},top=${top},frame=false,alwaysOnTop=true,transparent=true,resizable=false,fullscreenable=false,title=Relay`) !== null
  if (out) localStorage.setItem("relay.pill", "open")
  render()
  return out
}
const obey = ({ id, from, dial: wanted }) => {
  if (state.contacts.some((c) => c.id === id)) current = id
  render()
  if (wanted) dial(from)
  if (asks) asks.dial = false // so it does not call again when this window loads again
}
if (small) {
  navigator.locks.request("relay.pill", () => new Promise(() => {}))
  pill.onmessage = ({ data }) => { window.focus(); if (data) obey(data) }
  if (!app) addEventListener("pagehide", () => localStorage.setItem("relay.spot", JSON.stringify([screenX, screenY])))
}
/** Where the mouse went down. The Mac's window follows the mouse, so only the place on the screen tells a drag from a click. */
let grab = null
if (app) $("pill").addEventListener("pointerdown", (e) => {
  if (e.button !== 0 || e.target.closest("#mic,#call")) return
  grab = [e.screenX, e.screenY]
  app.postMessage({ drag: true })
})
const dragged = (e) => grab !== null && e.detail > 0 && Math.hypot(e.screenX - grab[0], e.screenY - grab[1]) > 3
/** On purpose, so it stays away. Otherwise the next Relay page in T3 Code brings it back. */
const hide = () => { if (app) return app.postMessage({ hide: true }); localStorage.removeItem("relay.pill"); window.close() }
addEventListener("click", () => out && pill.postMessage(null))
const float = async () => {
  if (floating || touch || inT3 || !("documentPictureInPicture" in window)) return
  try {
    floating = await documentPictureInPicture.requestWindow(size)
  } catch { return } // Some browsers have it but refuse it. The widget then simply stays in the page.
  const { document: other } = floating
  // The rules themselves, not a link to them, so the widget never shows up unstyled.
  other.head.append(el("style", { textContent: [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]).map((rule) => rule.cssText).join("\n") }))
  other.documentElement.lang = "en"
  other.documentElement.className = "floating"
  other.title = "Relay"
  other.body.append($("app"))
  panel = null
  render()
  floating.addEventListener("keydown", keyDown)
  floating.addEventListener("keyup", keyUp)
  floating.addEventListener("pagehide", () => { floating = null; document.body.prepend($("app")); panel = phone ? "said" : "bots"; render() })
}
/** The Mac app makes its whole window bigger. A phone has its own size. */
const scale = () => { if (app) app.postMessage({ width: innerWidth, height: innerHeight, zoom: prefs.size }); else if (!small && !touch) { document.documentElement.style.zoom = prefs.size; document.documentElement.style.setProperty("--size", prefs.size) } }
/** Room for what is open under the pill. Browsers allow this only right after a click. Says if it is not enough for all of it. */
const fit = () => {
  if (!floating) return false
  const under = small ? [$("notice"), $("setup"), $("needs")].filter((part) => !part.hidden) : []
  const open = panel !== null || under.length > 0, width = app && !open ? narrow : size.width
  $("app").classList.toggle("open", open) // First the width, because the heights depend on it.
  const parts = under.map((part) => part.offsetHeight + 6)
  if (panel !== null) parts.push([$("bar"), $("fresh"), $("write")].reduce((sum, part) => sum + part.offsetHeight, 0) + $("panel").scrollHeight + 8)
  const wanted = parts.reduce((sum, part) => sum + part, size.height), full = wanted > 540
  // A line that comes and goes while a bot works must not make the window jump.
  const steady = panel === "said" && (phone || live || state?.busy[current]) && innerHeight > wanted && innerHeight - wanted < 90
  const height = steady ? innerHeight : Math.min(540, wanted)
  if (small && Math.abs(innerHeight - height) < 2 && Math.abs(innerWidth - width) < 2) return full
  if (app) { app.postMessage({ width, height, zoom: prefs.size }); return full }
  try { floating.resizeTo(width + floating.outerWidth - floating.innerWidth, height + floating.outerHeight - floating.innerHeight) } catch {}
  return full
}
// Chrome may float the widget by itself when the user leaves this tab during a call.
try { navigator.mediaSession.setActionHandler("enterpictureinpicture", () => { if (phone) float() }) } catch {}
$("who").onclick = $("middle").onclick = (e) => state && !dragged(e) && show(panel === null ? "bots" : null)
$("close").onclick = () => state && show(null)
$("bots").onclick = () => state && show("bots")
$("chat").onclick = () => state && show("said")
$("gear").onclick = () => state && show("settings")
// ------------------------------------------------------------------------------------------- sound
let audio
const speaker = () => (audio ??= new AudioContext())
let playing = [], playAt = 0
const speaking = (on) => $("app").classList.toggle("speaking", on)
const play = async (bytes) => {
  const context = speaker()
  await context.resume()
  const buffer = await context.decodeAudioData(bytes)
  const source = new AudioBufferSourceNode(context, { buffer })
  source.connect(context.destination)
  playAt = Math.max(playAt, context.currentTime + 0.02)
  source.start(playAt)
  playAt += buffer.duration + 0.09
  playing.push(source)
  speaking(true)
  source.onended = () => { playing = playing.filter((s) => s !== source); if (!playing.length) speaking(false) }
}
const hush = () => {
  live?.abort.abort()
  for (const source of playing) source.stop()
  playing = []
  playAt = 0
  speaking(false)
}
const preview = async (voice, speed, need) => {
  if (state.voice.state !== "ready") return
  hush()
  const response = await fetch(`/api/preview?voice=${voice}&speed=${speed}${need ? `&need=${encodeURIComponent(need)}` : ""}`)
  if (response.ok) await play(await response.arrayBuffer())
}
/** Live news from Relay: one JSON object per line. */
const news = async (path, request, onEvent) => {
  const response = await fetch(path, request)
  if (!response.ok) throw new Error("Relay did not accept that.")
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let rest = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) return
    const lines = (rest + value).split("\n")
    rest = lines.pop()
    for (const line of lines) await onEvent(JSON.parse(line))
  }
}

// --------------------------------------------------------------------------------------- live calls
const level = (stream) => {
  const node = speaker().createAnalyser(), samples = new Float32Array(node.fftSize)
  speaker().createMediaStreamSource(stream).connect(node)
  return () => { node.getFloatTimeDomainData(samples); return Math.sqrt(samples.reduce((sum, x) => sum + x * x, 0) / samples.length) }
}
const hangUp = (why = "") => {
  if (!phone) return
  const old = phone
  phone = null
  old.abort.abort()
  old.pc.close()
  for (const track of old.mic?.getTracks() ?? []) track.stop()
  clearInterval(old.watch)
  $("line").srcObject = null
  app?.postMessage({ call: false })
  speaking(false)
  for (const _ of bars) drawWave(0, false)
  if (why) trouble(why)
  refresh()
}
/** `from` is a Call button in a T3 Code thread, or a thread that waits. The bot then knows what that thread is about. */
const dial = async (from = "") => {
  hangUp()
  hush()
  say("")
  leftClosed = false
  const mine = { contactId: current, you: "", bot: "", done: {}, since: 0, news: Date.now(), muted: false, abort: new AbortController(), pc: new RTCPeerConnection() }
  phone = mine
  app?.postMessage({ call: true })
  panel = floating || panel === null ? null : "said"
  render()
  try {
    if (!navigator.mediaDevices) throw new Error("The browser only allows the microphone on localhost or https.")
    speaker().resume()
    const { pc } = mine
    mine.mic = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
    if (phone !== mine) return mine.mic.getTracks().forEach((track) => track.stop())
    pc.addTrack(mine.mic.getAudioTracks()[0], mine.mic)
    pc.createDataChannel("oai-events") // The voice service expects this channel, but Relay reads the words on the server.
    const mineLevel = level(mine.mic)
    let theirs = () => 0
    pc.ontrack = ({ streams: [stream] }) => { $("line").srcObject = stream; theirs = level(stream) } // An audio element, so echo cancellation works.
    pc.onconnectionstatechange = () => {
      if (phone !== mine) return
      if (pc.connectionState === "connected" && mine.since === 0) { mine.since = Date.now(); render() }
      if (pc.connectionState === "failed") hangUp("The connection dropped. Call again.")
    }
    let quiet = 0
    mine.watch = setInterval(() => {
      // Relay says something every ten seconds. Without it nobody would end the call, and the call costs money.
      if (Date.now() - mine.news > 30_000) return hangUp("Relay stopped answering, so the call ended.")
      const loud = theirs()
      quiet = loud > 0.008 ? 0 : quiet + 1
      speaking(quiet < 6)
      const you = mine.muted ? 0 : mineLevel()
      drawWave(Math.max(loud, you) * 7, loud >= you && loud > 0.008)
    }, 80)
    await pc.setLocalDescription(await pc.createOffer())
    await new Promise((ready) => {
      const check = () => pc.iceGatheringState === "complete" && ready()
      pc.onicegatheringstatechange = check
      check()
      setTimeout(ready, 1500)
    })
    const path = `/api/contacts/${mine.contactId}/call${from === "" ? "" : `?from=${encodeURIComponent(from)}`}`
    await news(path, { method: "POST", headers: { "x-relay": "1", "content-type": "application/sdp" }, body: pc.localDescription.sdp, signal: mine.abort.signal }, async (event) => {
      if (phone !== mine) return
      mine.news = Date.now()
      if (event.type === "answer") await pc.setRemoteDescription({ type: "answer", sdp: event.sdp })
      if (event.type === "words") {
        if (mine.done[event.from] !== false) mine[event.from] = ""
        mine[event.from] += event.text
        mine.done[event.from] = false
        if (event.from === "bot") showReply()
      }
      if (event.type === "line") { mine[event.from] = event.text; mine.done[event.from] = true; refresh() }
      if (event.type === "copy") copied(event.text)
      if (event.type === "work" || event.type === "working") await refresh()
      if (event.type === "open") openThread(event.address)
      if (event.type === "transfer") { await refresh(); return choose(event.contactId) }
      if (event.type === "fault") say(event.text)
      if (event.type === "ended") return hangUp(event.text)
      if (phone === mine) render()
    })
    if (phone === mine) hangUp("The call ended.")
  } catch (error) {
    if (error.name !== "AbortError" && phone === mine) hangUp(micProblem(error))
  }
}
const mute = () => {
  if (!phone) return
  phone.muted = !phone.muted
  for (const track of phone.mic?.getAudioTracks() ?? []) track.enabled = !phone.muted
  render()
}
$("call").onclick = async () => {
  if (!state) return
  if (phone) return hangUp()
  // The free way has no calls, but the Mac app's shortcut presses this button too: once to talk, once more to send.
  if (state.calls.state !== "ready") return holding ? release() : listen()
  if (await popOut()) return
  await float()
  dial()
}

// ------------------------------------------------------------------------- hold to talk, the free way
const recorder = URL.createObjectURL(new Blob([`registerProcessor("tap", class extends AudioWorkletProcessor {
  process([input]) { if (input[0]) this.port.postMessage(input[0].slice()); return true } })`], { type: "text/javascript" }))
let mic = null, holding = false

const wav = (chunks) => {
  const count = chunks.reduce((sum, c) => sum + c.length, 0)
  const view = new DataView(new ArrayBuffer(44 + count * 2))
  const word = (at, text) => [...text].forEach((c, i) => view.setUint8(at + i, c.charCodeAt(0)))
  word(0, "RIFF"); view.setUint32(4, 36 + count * 2, true); word(8, "WAVEfmt "); view.setUint32(16, 16, true)
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 16000, true); view.setUint32(28, 32000, true)
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, count * 2, true)
  let at = 44
  for (const chunk of chunks) for (const s of chunk) { view.setInt16(at, Math.max(-1, Math.min(1, s)) * 32767, true); at += 2 }
  return view.buffer
}

const micProblem = (error) => error.name === "NotAllowedError" ? "Allow the microphone for this page, then try again." : error.name === "NotFoundError" ? "No microphone was found." : error.message

/** The bot put this in the clipboard. Where a page may not do that without a click, there is a button. */
const copied = (text) => toClipboard(text).then(() => flash("Copied to clipboard"), () =>
  say("The text is ready. ", true, el("button", { type: "button", className: "quiet", textContent: "Copy it", onclick: () => toClipboard(text).then(() => flash("Copied to clipboard"), () => {}) })))
/** One question and its answer: a recording, or typed words. Typed words are answered without a voice. */
const exchange = async (body) => {
  const typed = typeof body === "string"
  if (typed) { hush(); say("") }
  leftClosed = false
  const mine = { contactId: current, you: typed ? body : "", abort: new AbortController() }
  live = mine
  const from = about ? `?from=${encodeURIComponent(about)}` : ""
  render()
  try {
    let order = Promise.resolve()
    await news(`/api/contacts/${current}/turn${from}`, { method: "POST", headers: { "x-relay": "1", "content-type": typed ? "text/plain" : "audio/wav" }, body, signal: mine.abort.signal }, async (event) => {
      if (event.type === "heard") { mine.you = unsent = event.text; showReply(); await refresh() }
      if (event.type === "say") {
        unsent = ""
        showReply()
        if (event.audio) { const bytes = Uint8Array.from(atob(event.audio), (c) => c.charCodeAt(0)); order = order.then(() => live === mine && play(bytes.buffer)) }
      }
      if (event.type === "say") await refresh()
      if (event.type === "open") openThread(event.address)
      if (event.type === "copy") copied(event.text)
      if (event.type === "transfer") return choose(event.contactId)
      if (event.type === "fault") say(event.text)
      if (live === mine) render()
    })
    await order
  } catch (error) {
    if (error.name !== "AbortError") trouble(error.message)
  } finally {
    if (live === mine) live = null
    await refresh()
  }
}
/** During a call the bot answers typed words with its voice. */
const typeInCall = (text) => news(`/api/contacts/${phone.contactId}/turn`, { method: "POST", headers: { "x-relay": "1", "content-type": "text/plain" }, body: text }, (event) => { if (event.type === "fault") say(event.text) }).catch((error) => trouble(error.message)).then(refresh)
$("write").onsubmit = (event) => {
  event.preventDefault()
  const text = $("words").value.trim()
  if (text === "" || (live && !phone)) return
  $("words").value = ""
  byItself = false
  if (phone) typeInCall(text)
  else exchange(text)
}
const listen = async () => {
  if (holding || !state || phone) return
  holding = true
  hush()
  say("")
  $("mic").classList.add("on")
  render()
  try {
    if (state.ears.state !== "ready") { holding = false; idle(); return say(state.ears.state === "failed" ? state.ears.text : "Speech is still loading. The widget shows how far it is.", state.ears.state !== "failed") }
    if (!navigator.mediaDevices) throw new Error("The browser only allows the microphone on localhost or https.")
    speaker().resume()
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
    const context = new AudioContext({ sampleRate: 16000 }) // the browser resamples for us
    await context.audioWorklet.addModule(recorder)
    const tap = new AudioWorkletNode(context, "tap"), chunks = []
    tap.port.onmessage = ({ data }) => {
      chunks.push(data)
      $("mic").style.setProperty("--level", Math.min(1, Math.sqrt(data.reduce((s, x) => s + x * x, 0) / data.length) * 9))
    }
    context.createMediaStreamSource(stream).connect(tap)
    mic = { stream, context, chunks }
    if (!holding) release()
  } catch (error) {
    holding = false
    idle()
    trouble(micProblem(error))
  }
}
const idle = () => { $("mic").classList.remove("on"); if (state) render() }
const release = async () => {
  holding = false
  idle()
  if (!mic) return
  const { stream, context, chunks } = mic
  mic = null
  await new Promise((r) => setTimeout(r, 120)) // keep the end of the last word
  for (const track of stream.getTracks()) track.stop()
  context.close()
  const seconds = chunks.reduce((sum, c) => sum + c.length, 0) / 16000
  if (seconds < 0.35) return say("Keep holding while you speak.")
  exchange(wav(chunks))
}

const hold = $("mic")
hold.onpointerdown = (e) => { if (phone || !state) return; hold.setPointerCapture(e.pointerId); listen() }
hold.onpointerup = hold.onpointercancel = () => holding && release()
hold.onclick = () => mute()
hold.oncontextmenu = (e) => e.preventDefault()
const busyKey = (target) => target.closest?.("input,select,dialog") || (target.closest?.("button,a,summary") && target !== hold)
const keyDown = (e) => {
  if (e.code === "Escape") { if (playing.length || live) hush(); else if (small && panel) show(null) }
  if (e.code !== "Space" || !state || busyKey(e.target)) return
  e.preventDefault()
  if (e.repeat) return
  if (phone) mute()
  else if (state.calls.state !== "ready") listen()
}
const keyUp = (e) => { if (e.code === "Space" && holding) { e.preventDefault(); release() } }
addEventListener("keydown", keyDown)
addEventListener("keyup", keyUp)
addEventListener("blur", () => holding && release())

// ------------------------------------------------------------------------------------------- start
scale()
await refresh()
const asked = new URLSearchParams(location.search)
if (asked.size) history.replaceState(null, "", "/") // so a reload does not call again
if (asked.has("t3") && state) say(`T3 Code is connected. What your bots may do: ${levels[state.t3.access] ?? "Auto"}.`, true)
if (asked.has("problem")) say(asked.get("problem"))
if (state && asked.has("call") && state.contacts.some((c) => c.id === asked.get("call"))) {
  current = asked.get("call")
  localStorage.setItem("relay.contact", current)
  render()
  // Only a Call button that Relay itself made may call at once. Any other page can send the user here too.
  const id = asked.get("from"), from = id && (await api("GET", `/api/invitations/${encodeURIComponent(id)}`)).known ? id : undefined
  const wanted = from !== undefined && state.calls.state === "ready"
  if (!(await popOut(from, wanted)) && wanted) dial(from)
} else if (state && inT3 && localStorage.getItem("relay.pill")) popOut(undefined, false)
if (state && asks) obey(asks)
if (state?.goOn && !app && !inT3) {
  const { to, access, tools: forTools } = state.goOn
  await api("DELETE", "/api/go-on")
  if (to !== "t3" || state.t3.state === "ready") panel = "settings"
  if (to !== "t3") looking = to
  if (to === "t3" && forTools) { unfolded = "Integrations"; await readTools(); wish = { id: "screen" }; await allowTools() }
  else if (to === "t3") await connect(access)
  else if (to === "chatgpt") await turnOn(to)
  else render()
}
const keepUp = async () => { await refresh(); setTimeout(keepUp, state && Object.keys(state.busy).length ? 1200 : 3000) }
setTimeout(keepUp, 3000)
