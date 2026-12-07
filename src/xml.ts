/**
 * k9o-s3-connector: a small, bounded XML reader for the one answer this extension parses, ListObjectsV2.
 *
 * It is not a general XML parser. It refuses, with a thrown `XmlRefused` carrying a fixed word:
 *   - a document type declaration, an entity declaration, a processing instruction other than the leading XML
 *     declaration, a CDATA section, and a comment (`doctype`, `pi`, `cdata`, `comment`): nothing here defines or expands
 *     an entity, so there is nothing to expand a second time;
 *   - any `&name;` that is not one of the five predefined entities or a numeric character reference to a code point XML
 *     allows (`entity`);
 *   - input over `MAX_XML_BYTES`, nesting deeper than `MAX_DEPTH`, more than `MAX_NODES` elements, or text over
 *     `MAX_TEXT_CHARS` in one element (`too_large`, `too_deep`);
 *   - mismatched or unclosed tags, a name outside `[A-Za-z][A-Za-z0-9_.:-]{0,63}`, or a `<` inside an attribute (`malformed`).
 *
 * Attributes are skipped, never read. It makes no network call and reads no file.
 */

export const MAX_XML_BYTES = 512 * 1024;
export const MAX_DEPTH = 8;
export const MAX_NODES = 20_000;
export const MAX_TEXT_CHARS = 8192;

export type XmlRefusal = "doctype" | "pi" | "cdata" | "comment" | "entity" | "too_large" | "too_deep" | "malformed";

export class XmlRefused extends Error {
  constructor(readonly reason: XmlRefusal) {
    super(`xml refused: ${reason}`);
  }
}

export type XmlNode = { name: string; text: string; children: XmlNode[] };

const NAME_RE = /^[A-Za-z][A-Za-z0-9_.:-]{0,63}$/;
const ENTITY_RE = /&(?:(amp|lt|gt|quot|apos)|#([0-9]{1,7})|#x([0-9A-Fa-f]{1,6}));/g;

function allowedCodePoint(n: number): boolean {
  return n === 0x9 || n === 0xa || n === 0xd || (n >= 0x20 && n <= 0xd7ff) || (n >= 0xe000 && n <= 0xfffd) || (n >= 0x10000 && n <= 0x10ffff);
}

/** Resolves the five predefined entities and numeric references; any other `&` is refused. */
export function decodeText(raw: string): string {
  if (!raw.includes("&")) return raw;
  // Any "&" that is not the start of a reference this reader knows is refused: no named entity but the five.
  if (raw.replace(ENTITY_RE, "").includes("&")) throw new XmlRefused("entity");
  return raw.replace(ENTITY_RE, (_m, named: string | undefined, dec: string | undefined, hex: string | undefined) => {
    if (named !== undefined) return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[named]!;
    const n = dec !== undefined ? Number(dec) : parseInt(hex!, 16);
    if (!allowedCodePoint(n)) throw new XmlRefused("entity");
    return String.fromCodePoint(n);
  });
}

/** Parses `input` into a tree of elements with their text. */
export function parseXml(input: string): XmlNode {
  if (typeof input !== "string" || input.length > MAX_XML_BYTES) throw new XmlRefused("too_large");
  let i = 0;
  // The optional XML declaration, at the very start only.
  if (input.startsWith("<?xml")) {
    const end = input.indexOf("?>");
    if (end === -1) throw new XmlRefused("malformed");
    i = end + 2;
  }
  const root: XmlNode = { name: "#document", text: "", children: [] };
  const stack: XmlNode[] = [root];
  let nodes = 0;
  const n = input.length;
  while (i < n) {
    const lt = input.indexOf("<", i);
    const text = input.slice(i, lt === -1 ? n : lt);
    const top = stack[stack.length - 1]!;
    if (text !== "") {
      if (stack.length === 1) {
        if (text.trim() !== "") throw new XmlRefused("malformed");
      } else {
        top.text += text;
        if (top.text.length > MAX_TEXT_CHARS * 6) throw new XmlRefused("too_large");
      }
    }
    if (lt === -1) break;
    if (input.startsWith("<!", lt)) {
      if (input.startsWith("<![CDATA[", lt)) throw new XmlRefused("cdata");
      if (input.startsWith("<!--", lt)) throw new XmlRefused("comment");
      throw new XmlRefused("doctype");
    }
    if (input.startsWith("<?", lt)) throw new XmlRefused("pi");
    // The end of this tag: the first ">" outside a quoted attribute value.
    let j = lt + 1;
    let quote = "";
    for (; j < n; j++) {
      const c = input[j]!;
      if (quote !== "") {
        if (c === quote) quote = "";
        else if (c === "<") throw new XmlRefused("malformed");
      } else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
      else if (c === "<") throw new XmlRefused("malformed");
    }
    if (j >= n) throw new XmlRefused("malformed");
    const inner = input.slice(lt + 1, j);
    i = j + 1;
    if (inner.startsWith("/")) {
      const name = inner.slice(1).trim();
      const open = stack.pop();
      if (open === undefined || stack.length === 0 || open.name !== name) throw new XmlRefused("malformed");
      open.text = decodeText(open.text);
      if (open.text.length > MAX_TEXT_CHARS) throw new XmlRefused("too_large");
      continue;
    }
    const selfClose = inner.endsWith("/");
    const head = selfClose ? inner.slice(0, -1) : inner;
    const name = /^[^\s/>]+/.exec(head)?.[0] ?? "";
    if (!NAME_RE.test(name)) throw new XmlRefused("malformed");
    if (++nodes > MAX_NODES) throw new XmlRefused("too_large");
    if (stack.length > MAX_DEPTH) throw new XmlRefused("too_deep");
    const node: XmlNode = { name, text: "", children: [] };
    top.children.push(node);
    if (!selfClose) stack.push(node);
  }
  if (stack.length !== 1 || root.children.length !== 1) throw new XmlRefused("malformed");
  return root.children[0]!;
}

export const child = (n: XmlNode, name: string): XmlNode | undefined => n.children.find((c) => c.name === name);
export const childText = (n: XmlNode, name: string): string | undefined => child(n, name)?.text;
