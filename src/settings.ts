/**
 * k9o-s3-connector: the install's own settings and how a read of them is judged. A request body never supplies one of them.
 *
 * The read itself (`GET /@<project>/extensions/<slug>/config`, function/config-reader.ts) fails closed: any non-200 answer,
 * malformed or missing value, timeout or `needsReview` is `undefined`, and the caller refuses. There is no fallback to the
 * declared default. The buckets and the regions are not settings: they come from the install's credential binding
 * (src/destination.ts).
 */
import { byteLength, prefixProblem } from "./keys.ts";

/** The declared defaults. Shown to the operator by the Console; never used when a read fails. */
export const DEFAULT_RATE_LIMIT_PER_MINUTE = 60;
/** The bounds of `outbound_rate_limit_per_minute`; -1 means no ceiling. */
export const RATE_LIMIT_MIN = 1;
export const RATE_LIMIT_MAX = 100_000;

/**
 * The most bytes of one object this extension carries. The platform's send route caps the request body, and its answer, at
 * `K9O_SEND_BODY_MAX_BYTES` (512 KiB by default, never more than 512 KiB), counted on the decoded bytes: the headers are
 * not part of it. The same figure is the ceiling here, so the setting can never ask for more than the platform admits. A
 * deployment that lowers its own cap refuses a larger object with `S3_CONNECTOR_OBJECT_TOO_LARGE`.
 */
export const OBJECT_BYTES_MAX = 512 * 1024;
export const OBJECT_BYTES_MIN = 1;
export const DEFAULT_OBJECT_BYTES = OBJECT_BYTES_MAX;
/** The longest `object_prefix`, in characters: the manifest pattern allows 8 parts of 31 characters and their slashes. */
export const KEY_PREFIX_MAX_CHARS = 256;

export type InstallSettings = {
  /** "" = none. Every key and every list prefix must start with it. */
  readonly objectPrefix: string;
  readonly maxObjectBytes: number;
  /** -1 = no ceiling. */
  readonly outboundRateLimitPerMinute: number;
};

export interface SettingsReader {
  read(): Promise<InstallSettings | undefined>;
}

/** The settings in an answer's `values`, or `undefined` when any one is missing or out of its declared bounds. */
export function parseSettings(v: Record<string, unknown>): InstallSettings | undefined {
  const prefix = v["object_prefix"];
  const max = v["max_object_bytes"];
  const rate = v["outbound_rate_limit_per_minute"];
  if (typeof prefix !== "string" || prefix.length > KEY_PREFIX_MAX_CHARS || byteLength(prefix) > 1024 || prefixProblem(prefix) !== null || !(prefix === "" || prefix.endsWith("/"))) return undefined;
  if (typeof max !== "number" || !Number.isInteger(max) || max < OBJECT_BYTES_MIN || max > OBJECT_BYTES_MAX) return undefined;
  if (typeof rate !== "number" || !Number.isInteger(rate) || !(rate === -1 || (rate >= RATE_LIMIT_MIN && rate <= RATE_LIMIT_MAX))) return undefined;
  return { objectPrefix: prefix, maxObjectBytes: max, outboundRateLimitPerMinute: rate };
}
