// Turns a bot's written words into parts of the page: paragraphs, lists, code and links. Only text goes in, never HTML.
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props)
  node.append(...children)
  return node
}

/** The address of a thread in T3 Code's app, from any link to it. The same rule as `threadAddress` in `src/Reply.ts`. */
export const threadAddress = (link) => {
  const [, place, thread] = /^(?:t3-thread:\/\/v2|https:\/\/app\.t3\.codes\/threads)\/([\w-]+)\/([\w%:.-]+)/.exec(link) ?? []
  try {
    return place && thread ? `t3code://threads/${place}/${encodeURIComponent(decodeURIComponent(thread))}` : undefined
  } catch { return undefined }
}

const inline = (text, link) => {
  const parts = []
  let at = 0
  for (const found of text.matchAll(/`([^`]+)`|\*\*(.+?)\*\*|!?\[([^\]]*)\]\(([^)\s]+)\)|((?:https?|t3-thread):\/\/[^\s<>)\]]*[^\s<>)\].,;:!?'"])/g)) {
    const [whole, code, bold, label, target, bare] = found, address = target ?? bare
    parts.push(text.slice(at, found.index))
    parts.push(code !== undefined ? el("code", { textContent: code })
      : bold !== undefined ? el("b", {}, ...inline(bold, link))
      : /^(https?|t3-thread):\/\//.test(address) ? link(label || (threadAddress(address) ? "Open the thread" : address.replace(/^https?:\/\/(www\.)?/, "")), address)
      : label ?? whole)
    at = found.index + whole.length
  }
  return [...parts, text.slice(at)].filter((part) => part !== "")
}

const item = /^(\s*)(?:[-*•]|\d+[.)])\s+(.*)$/
/** `link(label, address)` makes a link, and `block(node, text)` puts a list or code on the page, with the words to copy. */
export const written = (text, { block, link }) => {
  const nodes = [], lines = text.split("\n")
  for (let i = 0; i < lines.length;) {
    const line = lines[i]
    if (line.trim() === "") { i++; continue }
    if (/^\s*```/.test(line)) {
      const end = lines.findIndex((other, at) => at > i && /^\s*```\s*$/.test(other)), code = lines.slice(i + 1, end === -1 ? undefined : end).join("\n")
      nodes.push(block(el("pre", { textContent: code }), code))
      i = end === -1 ? lines.length : end + 1
      continue
    }
    if (item.test(line)) {
      const from = i, list = el(/^\s*\d/.test(line) ? "ol" : "ul")
      for (; i < lines.length && lines[i].trim() !== "" && !/^\s*```/.test(lines[i]); i++) {
        const [, space, words] = item.exec(lines[i]) ?? []
        if (words === undefined) list.lastChild.append(" ", ...inline(lines[i].trim(), link)) // A long point that goes on.
        else list.append(el("li", { className: space.length > 1 ? "under" : "" }, ...inline(words, link)))
      }
      nodes.push(block(list, lines.slice(from, i).join("\n")))
      continue
    }
    const from = i
    while (i < lines.length && lines[i].trim() !== "" && !item.test(lines[i]) && !/^\s*```/.test(lines[i])) i++
    const words = lines.slice(from, i), title = /^#+\s+/.test(words[0])
    if (title) i = from + 1
    nodes.push(title ? el("b", { className: "title" }, ...inline(words[0].replace(/^#+\s+/, ""), link)) : el("p", {}, ...words.flatMap((line, n) => [...(n ? [el("br")] : []), ...inline(line, link)])))
  }
  return nodes
}
