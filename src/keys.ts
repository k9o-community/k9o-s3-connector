/**
 * k9o-s3-connector: object keys and the one place they are percent-encoded.
 *
 * A key is 1 to 1024 bytes of UTF-8 with no control character, no leading "/", no backslash and no empty, "." or ".."
 * segment (so no "//" and no trailing "/"). It is encoded once, here, byte by byte: every byte outside the unreserved set
 * `A-Z a-z 0-9 - . _ ~` becomes %XX (upper case), and "/" between segments stays. That encoded form is the form that is
 * sent and signed; nothing downstream encodes again, so a literal "%2F" in a key travels as "%252F".
 */

export const KEY_MAX_BYTES = 1024;

const utf8 = new TextEncoder();

/** True when `s` holds no lone surrogate, so it has a UTF-8 form. */
function wellFormed(s: string): boolean {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff) {
      const n = s.charCodeAt(i + 1);
      if (!(n >= 0xdc00 && n <= 0xdfff)) return false;
      i++;
    } else if (c >= 0xdc00 && c <= 0xdfff) {
      return false;
    }
  }
  return true;
}

/** C0, DEL and C1 controls, and the line and paragraph separators. */
const CONTROL_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

export type KeyProblem =
  | "not_a_string"
  | "empty"
  | "too_long"
  | "bad_encoding"
  | "control_character"
  | "leading_slash"
  | "backslash"
  | "empty_segment"
  | "dot_segment";

/** The first rule a key breaks, or null. The problem is a fixed word: it never carries the key. */
export function keyProblem(key: unknown): KeyProblem | null {
  if (typeof key !== "string") return "not_a_string";
  if (key.length === 0) return "empty";
  if (!wellFormed(key)) return "bad_encoding";
  if (utf8.encode(key).length > KEY_MAX_BYTES) return "too_long";
  if (CONTROL_RE.test(key)) return "control_character";
  if (key.startsWith("/")) return "leading_slash";
  if (key.includes("\\")) return "backslash";
  for (const seg of key.split("/")) {
    if (seg === "") return "empty_segment";
    if (seg === "." || seg === "..") return "dot_segment";
  }
  return null;
}

/**
 * A `object_prefix` setting or a list `prefix`: the text a key starts with. It may be empty and may end in "/"; otherwise it
 * follows a key's rules. One trailing "/" is dropped before the key rules are applied.
 */
export function prefixProblem(prefix: unknown): KeyProblem | null {
  if (typeof prefix !== "string") return "not_a_string";
  if (prefix === "") return null;
  const body = prefix.endsWith("/") ? prefix.slice(0, -1) : prefix;
  if (body === "") return "empty_segment";
  return keyProblem(body);
}

const UNRESERVED = /[A-Za-z0-9\-._~]/;

/** Percent-encodes every byte of `s` outside the unreserved set. "/" is encoded too. */
export function encodeComponent(s: string): string {
  let out = "";
  for (const b of utf8.encode(s)) {
    const ch = String.fromCharCode(b);
    out += b < 0x80 && UNRESERVED.test(ch) ? ch : `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return out;
}

/** The encoded path of a valid key: each segment encoded, "/" kept between them. Throws on an invalid key (a caller checks first). */
export function encodeKeyPath(key: string): string {
  if (keyProblem(key) !== null) throw new Error("encodeKeyPath: not a valid key");
  return key.split("/").map(encodeComponent).join("/");
}

/** The UTF-8 length of a string, in bytes. */
export function byteLength(s: string): number {
  return utf8.encode(s).length;
}
