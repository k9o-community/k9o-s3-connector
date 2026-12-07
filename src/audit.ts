/**
 * k9o-s3-connector: the audit event for an outbound call, content-free and best effort.
 *
 * One event after each call attempt: the operation, the outcome (the vendor's status number, or `unsent` when core wrote no
 * request), the byte count of the object body (sent or received), the bucket the call named and, for a call that names one
 * key, a hash of the key. Never the key, a prefix, a content type, a url, a host, an object body or any vendor answer. A failed or refused emit never fails the call (the
 * route swallows it).
 *
 * The key hash is the first 32 hex characters of SHA-256 over the UTF-8 key. It lets two events about one key be matched
 * without naming it. It is not keyed: a key that someone could guess can be confirmed by hashing the guess.
 */
import type { ExtensionClient } from "@k9o/extension-runtime";

type AuditNamespace = ExtensionClient["audit"];

/** The bare event name; the platform stores it as `extensions.<slug>.outbound_call`. */
export const OUTBOUND_CALL_EVENT = "outbound_call";

export type Operation = "put" | "get" | "head" | "delete" | "list" | "buckets";
export type AuditEvent = { operation: Operation; outcome: string; bytes: number; bucket?: string; keyHash?: string };

export async function keyHash(key: string): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key)));
  return [...d.slice(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The closed payload: exactly these keys (snake_case; `key_hash` carries the event keyHash), nothing else is copied from the event. */
export function outboundCallPayload(e: AuditEvent): Record<string, unknown> {
  return { operation: e.operation, outcome: e.outcome, bytes: e.bytes, ...(e.bucket !== undefined ? { bucket: e.bucket } : {}), ...(e.keyHash !== undefined ? { key_hash: e.keyHash } : {}) };
}

export function emitOutboundCall(audit: AuditNamespace, e: AuditEvent): Promise<void> {
  return audit.emit(OUTBOUND_CALL_EVENT, outboundCallPayload(e));
}
