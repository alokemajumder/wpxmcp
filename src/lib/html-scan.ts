/**
 * Linear-time readers for HTML the server did not write.
 *
 * Pages come from the site, and a page can be shaped by anyone who can post a
 * comment on it. Regular expressions with two open-ended runs
 * (`<meta[^>]+name=…[^>]+content=`) go quadratic or worse on such input, so
 * tags are located with indexOf and each tag is parsed on its own, bounded.
 */

const MAX_TAG_CHARS = 4000;

/**
 * Lower-cases A–Z only, so the result has the same length as the input.
 * String.prototype.toLowerCase turns "İ" into two code units, which shifts
 * every index taken from the lowered copy.
 */
export function asciiLower(s: string): string {
  return s.replace(/[A-Z]+/g, (m) => m.toLowerCase());
}
const MAX_TAGS = 20_000;

export type TagAttrs = Record<string, string>;

/** Every `<name …>` opening tag, in document order, as its raw text. */
export function findTags(html: string, name: string, lower = asciiLower(html)): Array<{ tag: string; index: number; end: number }> {
  const needle = `<${name.toLowerCase()}`;
  const found: Array<{ tag: string; index: number; end: number }> = [];
  let from = 0;
  while (found.length < MAX_TAGS) {
    const index = lower.indexOf(needle, from);
    if (index === -1) break;
    from = index + needle.length;
    const after = lower.charCodeAt(from);
    // "<meta" must end the name: whitespace, "/", ">" — not "<metadata".
    if (!(after === 62 || after === 47 || after === 32 || after === 9 || after === 10 || after === 13 || after === 12)) continue;
    // The tag ends at the first ">" outside a quoted value (content="a > b").
    const limit = Math.min(lower.length, index + MAX_TAG_CHARS);
    let close = -1;
    let quote = 0;
    for (let i = from; i < limit; i++) {
      const c = lower.charCodeAt(i);
      if (quote) { if (c === quote) quote = 0; }
      else if (c === 34 || c === 39) quote = c;
      else if (c === 62) { close = i; break; }
    }
    if (close === -1) {
      // Unterminated or oversized: skip the region that was scanned, so a run
      // of broken tags costs one pass rather than one pass each.
      if (limit >= lower.length) break;
      from = limit;
      continue;
    }
    found.push({ tag: html.slice(index, close + 1), index, end: close + 1 });
    from = close + 1;
  }
  return found;
}

/** Attributes of one tag, names lower-cased. A bare attribute maps to "". */
export function tagAttrs(tag: string): TagAttrs {
  const attrs: TagAttrs = {};
  const body = tag.slice(0, MAX_TAG_CHARS).replace(/^<[^\s>/]+/, "").replace(/\/?>$/, "");
  const re = /([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    const key = m[1].toLowerCase();
    if (!(key in attrs)) attrs[key] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return attrs;
}

/** The first tag whose attribute equals a value (case-insensitive), as attributes. */
export function firstTagWhere(html: string, name: string, attr: string, value: string, lower?: string): TagAttrs | undefined {
  const want = value.toLowerCase();
  for (const { tag } of findTags(html, name, lower)) {
    const attrs = tagAttrs(tag);
    if ((attrs[attr] ?? "").toLowerCase().split(/\s+/).includes(want)) return attrs;
  }
  return undefined;
}

/** Elements with a closing tag (`<title>…</title>`, headings), bounded per element. */
export function findElements(html: string, name: string, lower = asciiLower(html), maxInner = 4000): Array<{ attrs: TagAttrs; inner: string; index: number }> {
  const closeNeedle = `</${name.toLowerCase()}`;
  const out: Array<{ attrs: TagAttrs; inner: string; index: number }> = [];
  let close = -2;
  for (const open of findTags(html, name, lower)) {
    if (close !== -1 && close < open.end) close = lower.indexOf(closeNeedle, open.end);
    if (close === -1) break;
    if (close - open.end > maxInner) continue;
    out.push({ attrs: tagAttrs(open.tag), inner: html.slice(open.end, close), index: open.index });
  }
  return out;
}

/** Images split by what their alt says: absent is a defect, empty is "decorative". */
export function imageAltSummary(html: string, lower?: string): { total: number; missing: number; decorative: number } {
  let missing = 0;
  let decorative = 0;
  const images = findTags(html, "img", lower);
  for (const { tag } of images) {
    const attrs = tagAttrs(tag);
    if (!("alt" in attrs)) missing++;
    else if (attrs.alt.trim() === "") decorative++;
  }
  return { total: images.length, missing, decorative };
}

/** Removes HTML comments without a backtracking regex. An unclosed comment runs to the end. */
export function stripComments(html: string): string {
  let out = "";
  let from = 0;
  for (;;) {
    const open = html.indexOf("<!--", from);
    if (open === -1) return out + html.slice(from);
    out += html.slice(from, open);
    const close = html.indexOf("-->", open + 4);
    if (close === -1) return out;
    from = close + 3;
  }
}

/** Drops whole elements whose content is not markup (script, style, textarea, template). */
export function stripElements(html: string, names: string[]): string {
  let out = html;
  for (const name of names) {
    const lower = asciiLower(out);
    const open = `<${name}`;
    const close = `</${name}`;
    let result = "";
    let from = 0;
    for (;;) {
      const start = lower.indexOf(open, from);
      if (start === -1) { result += out.slice(from); break; }
      result += out.slice(from, start);
      const end = lower.indexOf(close, start + open.length);
      if (end === -1) break; // unclosed: the rest is that element's content
      const gt = lower.indexOf(">", end);
      if (gt === -1) break;
      from = gt + 1;
    }
    out = result;
  }
  return out;
}
