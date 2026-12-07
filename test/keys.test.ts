/** Keys, prefixes and the one percent-encoder; the XML reader's limits. */
import { describe, expect, test } from "bun:test";
import { encodeComponent, encodeKeyPath, keyProblem, prefixProblem } from "../src/keys.ts";
import { MAX_DEPTH, MAX_XML_BYTES, XmlRefused, decodeText, parseXml } from "../src/xml.ts";

const refusal = (f: () => unknown): string => {
  try {
    f();
  } catch (e) {
    return e instanceof XmlRefused ? e.reason : "other";
  }
  return "none";
};

describe("keys", () => {
  test("keyProblem names the first rule broken, as a fixed word", () => {
    expect(keyProblem("a/b.txt")).toBeNull();
    expect(keyProblem("")).toBe("empty");
    expect(keyProblem("/a")).toBe("leading_slash");
    expect(keyProblem("a\\b")).toBe("backslash");
    expect(keyProblem("a//b")).toBe("empty_segment");
    expect(keyProblem("a/")).toBe("empty_segment");
    expect(keyProblem("a/../b")).toBe("dot_segment");
    expect(keyProblem("a/./b")).toBe("dot_segment");
    expect(keyProblem("a\u0001")).toBe("control_character");
    expect(keyProblem("k".repeat(1025))).toBe("too_long");
    expect(keyProblem(7)).toBe("not_a_string");
  });

  test("prefixProblem: empty, a folder and a name are fine; a leading slash, a dot segment and a lone slash are not", () => {
    for (const p of ["", "a", "a/", "a/b/", "tenant-a/2026/"]) expect([p, prefixProblem(p)]).toEqual([p, null]);
    for (const p of ["/", "/a", "a//", "a/../", "../", "./", "a\\b"]) expect([p, prefixProblem(p) !== null]).toEqual([p, true]);
  });

  test("encodeComponent leaves only unreserved characters and encodes every other byte, upper case", () => {
    expect(encodeComponent("AZaz09-._~")).toBe("AZaz09-._~");
    expect(encodeComponent(" /%?#&=+!'()*,;:@$[]")).toBe("%20%2F%25%3F%23%26%3D%2B%21%27%28%29%2A%2C%3B%3A%40%24%5B%5D");
    expect(encodeComponent("é€")).toBe("%C3%A9%E2%82%AC");
  });

  test("encodeKeyPath keeps the slashes between segments, encodes once, and throws on an invalid key", () => {
    expect(encodeKeyPath("a b/c%d")).toBe("a%20b/c%25d");
    expect(() => encodeKeyPath("")).toThrow();
    expect(() => encodeKeyPath("a/../b")).toThrow();
  });
});

describe("xml reader", () => {
  test("reads elements and text, ignores attributes and the declaration", () => {
    const n = parseXml(`<?xml version="1.0"?><A xmlns="x"><B>one</B><C/><B>two &amp; three</B></A>`);
    expect(n.children.map((c) => c.text)).toEqual(["one", "", "two & three"]);
  });

  test("refuses a doctype, an entity declaration, a processing instruction, CDATA and a comment", () => {
    expect(refusal(() => parseXml(`<!DOCTYPE a [<!ENTITY x "y">]><a/>`))).toBe("doctype");
    expect(refusal(() => parseXml(`<a><!ENTITY x "y"></a>`))).toBe("doctype");
    expect(refusal(() => parseXml(`<a><?php x ?></a>`))).toBe("pi");
    expect(refusal(() => parseXml(`<a><![CDATA[x]]></a>`))).toBe("cdata");
    expect(refusal(() => parseXml(`<a><!-- x --></a>`))).toBe("comment");
  });

  test("refuses any entity but the five and numeric references to allowed code points", () => {
    expect(decodeText("&lt;&gt;&amp;&quot;&apos;&#65;&#x42;")).toBe("<>&\"'AB");
    for (const t of ["&foo;", "&", "&amp", "&#0;", "&#x1;", "&#xD800;", "&#1114112;", "&#xFFFE;", "&lt"]) expect([t, refusal(() => decodeText(t))]).toEqual([t, "entity"]);
  });

  test("refuses mismatched, unclosed, doubled-root and badly named input, and a < inside an attribute", () => {
    for (const d of ["<a><b></a>", "<a>", "<a/><b/>", "text", "<1a/>", `<a x="<"/>`, "<a b='c></a>", ""]) expect([d, refusal(() => parseXml(d))]).toEqual([d, "malformed"]);
  });

  test("bounds input size, depth and node count", () => {
    expect(refusal(() => parseXml("a".repeat(MAX_XML_BYTES + 1)))).toBe("too_large");
    expect(refusal(() => parseXml("<a>".repeat(MAX_DEPTH + 3) + "</a>".repeat(MAX_DEPTH + 3)))).toBe("too_deep");
    expect(refusal(() => parseXml("<a>" + "<b/>".repeat(20_001) + "</a>"))).toBe("too_large");
    expect(refusal(() => parseXml("<a>" + "x".repeat(9000) + "</a>"))).toBe("too_large");
  });
});
