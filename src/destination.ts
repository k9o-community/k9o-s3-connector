/**
 * k9o-s3-connector: where the install's credential is bound, as the platform reports it.
 *
 * The bucket is chosen per call, inside what the installer bound. The installer binds the credential with either an
 * allow-list of 1 to 16 buckets (the value of the `{bucket}` path variable, an array) or `*` (any bucket the credential's own
 * account owns, with the manifest's path patterns still bounding every path); with 1 to 4 regional hosts
 * `s3.<region>.amazonaws.com`; and the platform pins the account the credential belongs to and names it on every request.
 * The function reads all of it per call from `GET /@<project>/extensions/<slug>/credentials/<role>/destination`
 * (function/config-reader.ts), which answers from the binding row only. The platform refuses any request outside the binding
 * as well; the checks here keep a malformed answer from ever becoming a url and refuse an unlisted bucket before anything is
 * sent.
 */

export const S3_ROLE = "aws-s3";

/** AWS's rules for a general-purpose bucket name, the same ones the platform's registry applies at bind. */
const BUCKET_RE = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const REGION_RE = /^[a-z]{2}(-[a-z]+)+-[0-9]$/;
const HOST_RE = /^s3\.([a-z]{2}(?:-[a-z]+)+-[0-9])\.amazonaws\.com$/;
const ACCOUNT_RE = /^[0-9]{12}$/;
/** The most buckets in an allow-list, the most bound hosts and the most path patterns. */
export const BUCKETS_MAX = 16;
export const HOSTS_MAX = 4;
export const PATTERNS_MAX = 4;
/** The value of the bucket variable that means any bucket the credential's account owns. */
export const WILDCARD = "*";

export function bucketOk(b: unknown): b is string {
  if (typeof b !== "string" || !BUCKET_RE.test(b) || b.length > 63) return false;
  if (b.includes("..") || b.includes(".-") || b.includes("-.")) return false;
  if (["xn--", "sthree-", "amzn-s3-demo-"].some((p) => b.startsWith(p))) return false;
  if (["-s3alias", "--ol-s3", ".mrap", "--x-s3", "--table-s3"].some((s) => b.endsWith(s))) return false;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(b)) return false;
  return true;
}

export function regionOk(r: unknown): r is string {
  return typeof r === "string" && REGION_RE.test(r);
}

export type BoundHost = { readonly region: string; readonly host: string };

/** The bucket scope the installer bound: a list of buckets, with the prefixes the platform admits for them, or `*` with the patterns. */
export type BucketScope =
  | { readonly kind: "allow_list"; readonly buckets: readonly string[]; readonly pathPrefixes: readonly string[] }
  | { readonly kind: "wildcard"; readonly pathPatterns: readonly string[] };

export type Destination = {
  readonly hosts: readonly BoundHost[];
  readonly scope: BucketScope;
  /** The 12-digit account the platform pinned, or null when the binding has none (the platform then refuses every send). */
  readonly ownerAccount: string | null;
};

export type DestinationState =
  | { state: "bound"; destination: Destination }
  /** The role has no credential bound to this install (the platform's `K9O_CREDENTIAL_ROLE_UNBOUND`). */
  | { state: "unbound" }
  /** The answer could not be read, was malformed, or did not describe one S3 bucket. The caller refuses. */
  | { state: "unavailable" };

export interface DestinationReader {
  read(): Promise<DestinationState>;
}

/** A path pattern under `*`: `/{bucket}/` then fixed folder segments, each ending in `/`. */
const PATTERN_RE = /^\/\{bucket\}\/(?:[A-Za-z0-9._~-]+\/)*$/;
function patternOk(p: unknown): p is string {
  return typeof p === "string" && p.length <= 256 && PATTERN_RE.test(p) && !p.split("/").some((seg) => seg === "." || seg === ".." || seg.includes(".."));
}

/** The `data` of a destination answer, judged. Anything that does not match the platform's documented shape is `unavailable`. */
export function parseDestination(data: unknown): DestinationState {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return { state: "unavailable" };
  const d = data as Record<string, unknown>;
  const rawHosts = d["hosts"];
  if (!Array.isArray(rawHosts) || rawHosts.length < 1 || rawHosts.length > HOSTS_MAX) return { state: "unavailable" };
  const hosts: BoundHost[] = [];
  for (const h of rawHosts) {
    const m = typeof h === "string" ? HOST_RE.exec(h) : null;
    if (m === null || !REGION_RE.test(m[1]!) || hosts.some((x) => x.host === h)) return { state: "unavailable" };
    hosts.push({ region: m[1]!, host: h as string });
  }
  const owner = d["ownerAccount"];
  if (owner !== null && !(typeof owner === "string" && ACCOUNT_RE.test(owner))) return { state: "unavailable" };
  const vars = d["variables"];
  if (typeof vars !== "object" || vars === null || Array.isArray(vars)) return { state: "unavailable" };
  const bucket = (vars as Record<string, unknown>)["bucket"];
  const patterns = d["pathPatterns"];
  const prefixes = d["pathPrefixes"];
  if (bucket === WILDCARD) {
    if (!Array.isArray(patterns) || patterns.length < 1 || patterns.length > PATTERNS_MAX || !patterns.every(patternOk) || new Set(patterns).size !== patterns.length) return { state: "unavailable" };
    return { state: "bound", destination: { hosts, scope: { kind: "wildcard", pathPatterns: [...(patterns as string[])] }, ownerAccount: owner as string | null } };
  }
  if (patterns !== null && patterns !== undefined) return { state: "unavailable" };
  if (!Array.isArray(bucket) || bucket.length < 1 || bucket.length > BUCKETS_MAX || !bucket.every(bucketOk) || new Set(bucket).size !== bucket.length) return { state: "unavailable" };
  if (!Array.isArray(prefixes) || !bucket.every((b) => prefixes.includes(`/${b}/`))) return { state: "unavailable" };
  return {
    state: "bound",
    destination: { hosts, scope: { kind: "allow_list", buckets: [...(bucket as string[])], pathPrefixes: prefixes.filter((p): p is string => typeof p === "string") }, ownerAccount: owner as string | null },
  };
}
