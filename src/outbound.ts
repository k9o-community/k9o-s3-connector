/**
 * k9o-s3-connector: the one vendor call behind each route, and the checks every request passes first.
 *
 * The request goes out through the injected sender (`credentials.send` on the `aws-s3` role); core signs it and adds the
 * credential and the owner header. Nothing here holds a secret, signs, or sets a credential or owner header. Each url is built
 * here, in full, from a bound regional host, the bucket the call names (checked against the binding first) and one validated
 * key: `https://s3.<region>.amazonaws.com/<bucket>/<key>` for an object, `https://s3.<region>.amazonaws.com/<bucket>?list-type=2...`
 * for a listing, `https://s3.<region>.amazonaws.com/` for the account's bucket names under `*`. The binding decides where the
 * call really goes and core refuses any other bucket, path, query or header.
 *
 * What is built, and what never is:
 *   - an object url always carries a key: `objectUrl` throws on an empty one, so put, head, get and delete never reach
 *     `/<bucket>/`;
 *   - an object url carries no query at all; the bucket url carries only `list-type`, `prefix`, `continuation-token` and `max-keys`;
 *   - the headers set are `content-type` (put only) and nothing else. `content-length` is the sender's: the platform refuses
 *     a guest-supplied one. No copy, grant, ACL, tagging, version or multipart header or parameter is ever built.
 *
 * One call per route, no retry. A vendor answer is read into a closed set of fields; no vendor body is passed on. Errors:
 *   - 429                                       -> 503 S3_CONNECTOR_VENDOR_RATE_LIMITED
 *   - 401 or 403                                -> 502 S3_CONNECTOR_ACCESS_DENIED
 *   - 404 on a get                              -> 404 S3_CONNECTOR_OBJECT_NOT_FOUND
 *   - any other failure                         -> 502 K9O_UPSTREAM_UNAVAILABLE, with the status only
 *   - the role is not bound (core refuses)      -> 409 K9O_STATE_CONFLICT, reason credential_not_bound
 *   - core refuses the operation                -> 403 K9O_ACCESS_DENIED, reason operation_refused, copy_source_refused or owner_account_unbound
 */
import { S3ErrorCode, S3ErrorHttpStatus } from "./errors.ts";
import type { SendRequest, SendResult, Sender } from "./credentials.ts";
import { encodeComponent, encodeKeyPath, keyProblem } from "./keys.ts";

export type RouteError = { status: number; code: string; message: string; context?: Record<string, unknown> };

/** What a call came to: the vendor's answer, or the error to give back. `outcome` is for the audit event. */
export type CallResult = { ok: true; res: SendResult; outcome: string } | { ok: false; error: RouteError; outcome: string };

export const roleError = (message: string, status: number, code: string, context?: Record<string, unknown>): RouteError => ({ status, code, message, ...(context !== undefined ? { context } : {}) });

export const s3Error = (code: S3ErrorCode, message: string, context?: Record<string, unknown>): RouteError => roleError(message, S3ErrorHttpStatus[code], code, context);

export const notBound = (): RouteError =>
  roleError("No S3 credential is bound to this install. Nothing was sent.", 409, "K9O_STATE_CONFLICT", { reason: "credential_not_bound" });

// ---- urls ------------------------------------------------------------------------------------------------------------------

/** The url of one object. The key must be valid: an empty key would be the bucket path `/<bucket>/`, so it throws. */
export function objectUrl(host: string, bucket: string, key: string): string {
  if (keyProblem(key) !== null) throw new Error("objectUrl: a valid key is required");
  return `https://${host}/${bucket}/${encodeKeyPath(key)}`;
}

/** The url of the service listing under `*`: the host and the path `/`, no query. */
export function serviceUrl(host: string): string {
  return `https://${host}/`;
}

export type ListQuery = { prefix?: string; continuationToken?: string; maxKeys: number };

/** The url of one listing page: the bucket path and the closed list query, keys spelled exactly as the platform admits them. */
export function listUrl(host: string, bucket: string, q: ListQuery): string {
  const parts = ["list-type=2"];
  if (q.prefix !== undefined && q.prefix !== "") parts.push(`prefix=${encodeComponent(q.prefix)}`);
  if (q.continuationToken !== undefined) parts.push(`continuation-token=${encodeComponent(q.continuationToken)}`);
  parts.push(`max-keys=${q.maxKeys}`);
  return `https://${host}/${bucket}?${parts.join("&")}`;
}

// ---- the call --------------------------------------------------------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** What a thrown send error is: core's own refusal, with its code and context. Never echoed beyond a fixed word. */
export function mapThrown(e: unknown): RouteError {
  const code = e instanceof Error ? (e as { code?: unknown }).code : undefined;
  const ctx = e instanceof Error && isObj((e as { context?: unknown }).context) ? ((e as unknown as { context: Record<string, unknown> }).context) : {};
  const reason = ctx["reason"];
  if (code === "K9O_CREDENTIAL_ROLE_UNBOUND") return notBound();
  if (code === "K9O_ACCESS_DENIED" && reason === "credential_destination_refused") {
    const detail = ctx["detail"];
    const word = detail === "operation_refused" || detail === "copy_source_refused" || detail === "owner_account_unbound" ? detail : "destination_refused";
    return roleError("The platform refused this request for the bound S3 credential. Nothing was sent.", 403, "K9O_ACCESS_DENIED", { reason: word });
  }
  if (code === "K9O_INVALID_FIELD_VALUE" && (reason === "too_large" || reason === "body_too_large")) {
    return s3Error(S3ErrorCode.OBJECT_TOO_LARGE, "The object is over the size the platform carries in one call.", { reason: "send_body_cap" });
  }
  if (code === "K9O_UPSTREAM_UNAVAILABLE" && reason === "response_too_large") {
    return s3Error(S3ErrorCode.OBJECT_TOO_LARGE, "The object is over the size the platform carries in one call.", { reason: "response_too_large" });
  }
  if (code === "K9O_RATE_LIMITED") return roleError("The platform's limit on sends is reached. Nothing was sent.", 429, "K9O_RATE_LIMITED", { reason: "platform_send_limit" });
  // Never echo what was thrown: it could hold a body.
  return roleError("S3 could not be reached.", 502, "K9O_UPSTREAM_UNAVAILABLE");
}

/** The error for a vendor status that is not a success, or null when the status is a 2xx. */
export function statusError(status: number): RouteError | null {
  if (status >= 200 && status <= 299) return null;
  if (status === 429) return s3Error(S3ErrorCode.RATE_LIMITED, "S3's rate limit was reached.");
  if (status === 401 || status === 403) return s3Error(S3ErrorCode.ACCESS_DENIED, "S3 refused the bound credential for this request.");
  return roleError("S3 answered with an error.", 502, "K9O_UPSTREAM_UNAVAILABLE", { status });
}

/**
 * Sends one request. A non-2xx answer is returned as `ok: true` with its status when the route wants to read it (a 404 on a
 * head or a get), so `status` handling is the route's: `callS3` only maps what was thrown.
 */
export async function callS3(send: Sender, req: SendRequest): Promise<CallResult> {
  let res: SendResult;
  try {
    res = await send(req);
  } catch (e) {
    return { ok: false, error: mapThrown(e), outcome: "unsent" };
  }
  const status = res.status >= 100 && res.status <= 599 ? res.status : 502;
  return { ok: true, res: { ...res, status }, outcome: String(status) };
}
