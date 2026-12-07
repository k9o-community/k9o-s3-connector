/**
 * k9o-s3-connector: what each answer carries back. Every vendor answer is read into a closed set of fields and each field is
 * checked; a field that does not fit its grammar is `null`. No vendor body, header or error text is passed on.
 */
import { byteLength } from "./keys.ts";
import { child, childText, parseXml, XmlRefused, type XmlNode } from "./xml.ts";

const TOKEN = "[A-Za-z0-9!#$&^_.+-]{1,127}";
const CONTENT_TYPE_RE = new RegExp(`^${TOKEN}/${TOKEN}(?:\\s*;\\s*[A-Za-z0-9!#$&^_.+-]{1,64}=(?:[A-Za-z0-9!#$&^_.+-]{1,128}|"[\\x20-\\x21\\x23-\\x7e]{0,128}"))*$`);
const ETAG_INNER_RE = /^[A-Za-z0-9+/=_-]{1,128}$/;
const HTTP_DATE_RE = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), (0[1-9]|[12][0-9]|3[01]) (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} ([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9] GMT$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const TOKEN_RE = /^[\x21-\x7e]{1,1024}$/;
const SIZE_RE = /^(0|[1-9][0-9]{0,14})$/;

export const CONTENT_TYPE_DEFAULT = "application/octet-stream";

/** A content type of `type/subtype` with optional parameters, at most 255 characters, or null. */
export function contentType(v: unknown): string | null {
  return typeof v === "string" && v.length <= 255 && CONTENT_TYPE_RE.test(v) ? v : null;
}

/** An entity tag without its quotes (and without a weak marker), or null. */
export function etag(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 140) return null;
  const inner = v.replace(/^W\//, "").replace(/^"(.*)"$/, "$1");
  return ETAG_INNER_RE.test(inner) ? inner : null;
}

/** A whole number of bytes from a `content-length` or `<Size>` value, or null. Bounded to 15 digits (safe in a double). */
export function byteCount(v: unknown): number | null {
  if (typeof v !== "string" || !SIZE_RE.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : null;
}

/** An HTTP date (`Tue, 25 Nov 2026 10:00:00 GMT`) as an ISO 8601 UTC time, or null. */
export function httpDate(v: unknown): string | null {
  if (typeof v !== "string" || !HTTP_DATE_RE.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** An ISO 8601 UTC time as the vendor writes it in a listing, as an ISO 8601 UTC time, or null. */
export function isoUtc(v: unknown): string | null {
  if (typeof v !== "string" || !ISO_UTC_RE.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** A continuation token: printable ASCII with no space, at most 1024 characters. */
export function pageToken(v: unknown): string | null {
  return typeof v === "string" && TOKEN_RE.test(v) ? v : null;
}

const header = (h: Record<string, string>, name: string): string | undefined => {
  for (const [k, v] of Object.entries(h)) if (k.toLowerCase() === name) return v;
  return undefined;
};

/** The metadata a get or a head carries: from the answer's headers only. */
export function objectMeta(h: Record<string, string>): { content_type: string | null; etag: string | null; last_modified: string | null; sizeHeader: number | null } {
  return {
    content_type: contentType(header(h, "content-type")),
    etag: etag(header(h, "etag")),
    last_modified: httpDate(header(h, "last-modified")),
    sizeHeader: byteCount(header(h, "content-length")),
  };
}

export type ListEntry = { key: string; size: number | null; last_modified: string | null; etag: string | null };
export type ListAnswer = { entries: ListEntry[]; key_count: number; is_truncated: boolean; next_token: string | null; skipped: number };

/** The most entries one listing page holds (ListObjectsV2's own maximum). */
export const LIST_PAGE_MAX = 1000;

const listableKey = (k: string): boolean => k.length > 0 && byteLength(k) <= 1024 && !/[\u0000-\u001f\u007f-\u009f]/.test(k) && !k.includes("\ufffd");

/**
 * Reads a ListObjectsV2 answer. Throws `XmlRefused` for a document the reader refuses (see xml.ts), and returns null for
 * well-formed XML that is not a listing. An entry whose key cannot be shown (empty, over 1024 bytes, a control character)
 * is left out and counted in `skipped`; the page has at most 1000 entries.
 */
export function parseListing(xml: string): ListAnswer | null {
  const root: XmlNode = parseXml(xml);
  if (root.name !== "ListBucketResult") return null;
  const entries: ListEntry[] = [];
  let skipped = 0;
  for (const c of root.children) {
    if (c.name !== "Contents") continue;
    if (entries.length + skipped >= LIST_PAGE_MAX) throw new XmlRefused("too_large");
    const key = childText(c, "Key");
    if (key === undefined || !listableKey(key)) {
      skipped++;
      continue;
    }
    entries.push({ key, size: byteCount(childText(c, "Size")), last_modified: isoUtc(childText(c, "LastModified")), etag: etag(childText(c, "ETag")) });
  }
  const truncated = childText(root, "IsTruncated");
  const next = child(root, "NextContinuationToken");
  const isTruncated = truncated === "true";
  return {
    entries,
    key_count: entries.length + skipped,
    is_truncated: isTruncated,
    next_token: isTruncated && next !== undefined ? pageToken(next.text) : null,
    skipped,
  };
}
