// Reads the Markdown list that starts at lines[from], or returns null when that
// line isn't a list item. Each item has its first line's text and the lines
// indented under it (more text, nested lists), dedented to render on their own.
// Blank lines between items keep the list going, and an ordered list keeps the
// number it starts at, so a list broken up by blank lines or sub-bullets isn't
// shown as several lists that each start at 1.
//
//   ordered  numbered (1.) rather than bulleted (-, * or +)
//   start    the first item's number
//   items    [{ text, body }]
//   next     the first line after the list
const ITEM = /^( *)(?:(\d{1,9})\.|[-*+])\s+(.*)$/;
const spaces = (line) => String(line ?? "").replace(/\t/g, "    ");
const indent = (line) => /^ */.exec(line)[0].length;

export function readList(lines, from) {
  const first = ITEM.exec(spaces(lines[from]));
  if (!first) return null;
  const base = first[1].length, ordered = first[2] !== undefined;
  // Another item of this list: the same kind, at about the first one's indent.
  const sibling = (line) => {
    const m = ITEM.exec(spaces(line));
    return m && m[1].length <= base + 1 && (m[2] !== undefined) === ordered ? m : null;
  };
  // Lines indented past the list's own marker are part of the item above them.
  const under = (line) => indent(spaces(line)) >= base + 2;
  const blanksFrom = (i) => {
    while (i < lines.length && !spaces(lines[i]).trim()) i++;
    return i;
  };
  const items = [];
  let i = from;
  for (let m; i < lines.length && (m = sibling(lines[i])); ) {
    const body = [];
    for (i++; i < lines.length; ) {
      const line = spaces(lines[i]);
      if (line.trim()) {
        if (!under(line)) break;
        body.push(line);
        i++;
        continue;
      }
      // Blank lines belong to the item only when more of it follows them.
      const after = blanksFrom(i);
      if (after >= lines.length || !under(lines[after])) break;
      for (; i < after; i++) body.push("");
    }
    const cut = Math.min(...body.filter((line) => line.trim()).map(indent));
    items.push({ text: m[3], body: body.map((line) => line.slice(cut)) });
    // Blank lines before the next item don't end the list.
    const after = blanksFrom(i);
    if (after > i && after < lines.length && sibling(lines[after])) i = after;
  }
  return { ordered, start: ordered ? Number(first[2]) : 1, items, next: i };
}
