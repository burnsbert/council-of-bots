// Match links before interpreting punctuation inside them as Markdown.
export function safeHref(raw) {
  if (raw.startsWith("/api/rooms/")) return raw;
  if (!/^(?:https?:\/\/|file:\/\/\/[^/])/i.test(raw)) return null;
  try {
    const url = new URL(raw);
    if (url.protocol === "http:" || url.protocol === "https:") return url.href;
    if (url.protocol === "file:" && !url.host && !url.pathname.startsWith("//")) return url.href;
  } catch {}
  return null;
}

// Preserve balanced parentheses (e.g. wiki titles) and IPv6 brackets.
export function bareUrl(token) {
  let parens = 0, brackets = 0;
  for (const c of token) {
    if (c === "(") parens++;
    if (c === ")") parens--;
    if (c === "[") brackets++;
    if (c === "]") brackets--;
  }
  let end = token.length;
  while (end) {
    const c = token[end - 1];
    if (c === ")" && parens < 0) parens++;
    else if (c === "]" && brackets < 0) brackets++;
    else if (!/[.,;:!?'”’}]/.test(c)) break;
    end--;
  }
  return token.slice(0, end);
}
