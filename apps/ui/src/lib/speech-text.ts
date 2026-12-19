/**
 * A reply's Markdown as words to read aloud: the text as the page shows it, without the markup a voice would
 * read out or stumble on (SER8 RT-UI-7). Fence lines go and a fenced block's lines are said as they are; headings'
 * `#`s, quotes' `>`, list markers and rules go; emphasis, strike-through and inline code keep their words; a link or
 * picture keeps its text, an autolink its address; a table row's cells are said one after another.
 */
export function speechText(markdown: string): string {
  const lines: string[] = [];
  let fence: string | undefined;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    const fenceMark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (fence !== undefined) {
      // A fence closes on a line of the same character at least as long as the one that opened it.
      if (fenceMark !== undefined && fenceMark[0] === fence[0] && fenceMark.length >= fence.length && line.trim() === fenceMark)
        fence = undefined;
      else lines.push(line);
      continue;
    }
    if (fenceMark !== undefined) {
      fence = fenceMark;
      continue;
    }
    lines.push(plainLine(line));
  }
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One line outside a fence, its block markup and then its inline markup taken off. */
function plainLine(line: string): string {
  // A rule, or a table's header separator, says nothing.
  if (/^\s{0,3}([-*_])(\s*\1){2,}\s*$/.test(line) || /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(line)) return "";
  let text = line
    .replace(/^\s{0,3}(>\s?)+/, "")
    .replace(/^\s{0,3}#{1,6}\s+/, "")
    .replace(/\s+#+\s*$/, "")
    .replace(/^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[[ xX]\]\s+)?/, "");
  // A table row: its cells, said one after another.
  if (/^\s*\|.*\|\s*$/.test(text))
    text = text
      .trim()
      .replace(/^\||\|$/g, "")
      .split("|")
      .map((cell) => cell.trim())
      .filter((cell) => cell !== "")
      .join(", ");
  return inline(text);
}

/** A line's inline markup taken off: what is said of code, links, pictures and emphasis is their words. */
function inline(text: string): string {
  return (
    text
      // Inline code first: what is inside it is said as written.
      .replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_match, _ticks: string, code: string) => code.trim())
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/<((?:https?|mailto):[^>\s]+)>/g, "$1")
      .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "$2")
      .replace(/~~(?=\S)([\s\S]*?\S)~~/g, "$1")
      .replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?![\w*])/g, "$1$2")
      // An underscore inside a word (snake_case) is no emphasis.
      .replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?![\w_])/g, "$1$2")
      .replace(/\\([\\`*_{}[\]()#+\-.!|~>])/g, "$1")
  );
}
