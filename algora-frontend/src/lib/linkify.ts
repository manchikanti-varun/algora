/**
 * Splits plain text into text and link parts. Only http(s) URLs and bare `www.` addresses become links, so `javascript:` and other
 * schemes stay plain text. Trailing punctuation that usually ends a sentence is left out of the link. Pure, so tests/linkify.test.mjs
 * can run it with plain Node.
 */
export type Part = { text: string; href?: string };
const candidate = /\b(?:https?:\/\/|www\.)[^\s<>"]+/gi;
function trim(url: string) {
  let end = url.length;
  while (end > 0) {
    const ch = url[end - 1];
    // A closing bracket stays when the URL also opened one, as in Wikipedia links such as .../Tree_(graph_theory).
    if (ch === ')' && (url.slice(0, end).match(/\(/g)?.length ?? 0) >= (url.slice(0, end).match(/\)/g)?.length ?? 0)) break;
    if (!/[.,;:!?'")\]}]/.test(ch)) break;
    end--;
  }
  return url.slice(0, end);
}
function safeHref(raw: string) {
  try {
    const url = new URL(/^www\./i.test(raw) ? `https://${raw}` : raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : undefined;
  } catch { return undefined; }
}
export function linkParts(text: string): Part[] {
  const parts: Part[] = [];
  let last = 0;
  for (const match of text.matchAll(candidate)) {
    const url = trim(match[0]);
    const href = url && safeHref(url);
    if (!href) continue;
    const start = match.index!;
    if (start > last) parts.push({ text: text.slice(last, start) });
    parts.push({ text: url, href });
    last = start + url.length;
  }
  if (last < text.length) parts.push({ text: text.slice(last) });
  return parts;
}
