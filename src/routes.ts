/**
 * k9o-s3-connector: the routes. Each object route makes one S3 call through the platform's egress (`credentials.send` on the
 * `aws-s3` role) and answers a closed set of fields. All are `operator-jwt` and `PROJECT_ADMIN`; the manifest declares them and
 * test/routes.test.ts pins the declared list, openapi.yaml and this table to one another.
 *
 *   POST /objects/put      POST /objects/get      POST /objects/head      POST /objects/delete
 *   GET /objects (one listing page)   GET /buckets (the buckets a call may name)
 *   GET /connection (what the Console page shows; no S3 call)
 *
 * What a request can and cannot do:
 *   - the bucket is named in each call and checked against the binding's allow-list (or, under `*`, against the bucket rule
 *     and the manifest's path patterns) before anything is sent; one client can switch buckets from call to call. The region
 *     is one of the bound hosts: implied when one is bound, named in the call when there are several. The host, the url and
 *     the account are never request fields: they come from the binding, and the platform adds the owner header itself;
 *   - the S3 request is built only from the fields each route lists; every other body field is ignored, including a field
 *     named like an install setting: a setting comes only from the install's own settings, read per call;
 *   - a setting or a binding that cannot be read refuses the call; a bucket, a region or a path the binding does not admit is
 *     refused; a key or a list prefix outside `object_prefix` is refused; the per-minute ceiling is counted in
 *     `s3_connector_rate_counters`, and a counter that cannot be read or written refuses the call. No call is made on any refusal.
 *
 * The audit event after each call carries the operation, outcome, byte count, the bucket and a key hash, never content, a url
 * or a key, and its failure never changes the answer.
 */
import type { BffNamespace, BffRequest, BffResponse, DispatchContext } from "@k9o/extension-runtime";
import { callS3, listUrl, notBound, objectUrl, roleError, s3Error, serviceUrl, statusError, type RouteError } from "./outbound.ts";
import { contentType as validContentType, CONTENT_TYPE_DEFAULT, pageToken, parseListing, LIST_PAGE_MAX, objectMeta } from "./answers.ts";
import { keyHash, type AuditEvent, type Operation } from "./audit.ts";
import type { Sender, SendRequest, SendResult } from "./credentials.ts";
import { bucketOk, regionOk, type Destination, type DestinationReader } from "./destination.ts";
import { S3ErrorCode } from "./errors.ts";
import { KEY_MAX_BYTES, byteLength, keyProblem, prefixProblem } from "./keys.ts";
import type { InstallSettings, SettingsReader } from "./settings.ts";
import { XmlRefused } from "./xml.ts";

export type RateTables = {
  query(table: string, filter?: Record<string, unknown>, opts?: { limit?: number }): Promise<{ rows: Array<Record<string, unknown>> }>;
  upsert(table: string, row: Record<string, unknown>, opts?: { conflictTarget?: string[] }): Promise<{ rowCount: number }>;
  delete?(table: string, filter: Record<string, unknown>): Promise<unknown>;
};

export type RouteDeps = {
  send: Sender;
  tables: RateTables;
  settings: SettingsReader;
  destination: DestinationReader;
  nowMs?: () => number;
  /** Best effort: a rejection is swallowed. */
  audit?: (event: AuditEvent) => Promise<void>;
};
export type DepsFor = (ctx: DispatchContext) => RouteDeps | Promise<RouteDeps>;

export type Route = {
  method: "GET" | "POST";
  /** The declared path template, exactly as in the manifest. */
  path: string;
  run: (req: BffRequest, deps: RouteDeps) => Promise<BffResponse>;
};

/** The verified roles that may use these routes. The manifest says PROJECT_ADMIN and the host enforces it; the handler checks again and fails closed. */
export const ADMIN_ROLES: ReadonlySet<string> = new Set(["PROJECT_ADMIN", "ORG_ADMIN", "ORG_OWNER"]);
/**
 * An operator's POST to the BFF carries at most 1 MiB. A put body of at most 512 KiB is at most 699,052 characters of base64,
 * so it and the rest of the JSON fit.
 */
export const OPERATOR_BFF_MAX_BYTES = 1024 * 1024;

export const RATE_TABLE = "s3_connector_rate_counters";

const failure = (e: RouteError): BffResponse => ({ status: e.status, body: { error: { code: e.code, message: e.message, ...(e.context !== undefined ? { context: e.context } : {}) } } });
const refuse = (status: number, code: string, message: string, context?: Record<string, unknown>): BffResponse => failure({ status, code, message, ...(context !== undefined ? { context } : {}) });
const invalid = (field: string, reason: string, message: string): RouteError => s3Error(S3ErrorCode.INVALID_REQUEST, message, { field, reason });

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

type Parsed<T> = { ok: true; value: T } | { ok: false; error: RouteError };

/** One more call in this minute, or the refusal. A counter that cannot be read or written refuses (fail closed). */
async function countCall(deps: RouteDeps, limit: number): Promise<BffResponse | undefined> {
  if (limit === -1) return undefined;
  const bucket = Math.floor((deps.nowMs ?? Date.now)() / 60_000);
  try {
    const { rows } = await deps.tables.query(RATE_TABLE, { minute_bucket: bucket }, { limit: 1 });
    const row = rows.find((r) => Number(r["minute_bucket"]) === bucket);
    const used = row === undefined ? 0 : Number(row["count"]);
    if (!Number.isInteger(used) || used < 0) return refuse(503, "rate_counter_unavailable", "The call counter could not be read. Nothing was sent.");
    if (used >= limit) return refuse(429, "K9O_RATE_LIMITED", "This install's per-minute limit for S3 calls is reached. Nothing was sent.");
    await deps.tables.upsert(RATE_TABLE, { minute_bucket: bucket, count: used + 1 }, { conflictTarget: ["minute_bucket"] });
  } catch {
    return refuse(503, "rate_counter_unavailable", "The call counter could not be read or written. Nothing was sent.");
  }
  // Housekeeping only: the minute before this one is no longer needed. A failure here changes nothing.
  try {
    await deps.tables.delete?.(RATE_TABLE, { minute_bucket: bucket - 1 });
  } catch {
    // ignored
  }
  return undefined;
}

// ---- request fields ---------------------------------------------------------------------------------------------------------

function keyField(b: Record<string, unknown>, s: InstallSettings): Parsed<string> {
  const key = b["key"];
  const problem = keyProblem(key);
  if (problem !== null) return { ok: false, error: invalid("key", problem, "key must be 1 to 1024 bytes of UTF-8 with no control character, no leading or doubled slash, no backslash and no . or .. segment") };
  if (!(key as string).startsWith(s.objectPrefix)) return { ok: false, error: roleError("The key is outside the object prefix set for this install. Nothing was sent.", 403, "K9O_ACCESS_DENIED", { reason: "key_outside_prefix" }) };
  return { ok: true, value: key as string };
}

const BASE64_RE = /^[A-Za-z0-9+/]*={0,2}$/;

/** Canonical standard base64 of at most `maxBytes` decoded bytes, as bytes. */
function bytesField(b: Record<string, unknown>, maxBytes: number): Parsed<Uint8Array> {
  const s = b["content_base64"];
  if (typeof s !== "string") return { ok: false, error: invalid("content_base64", "not_a_string", "content_base64 must be the object's bytes as standard base64") };
  // Bound the work before decoding: a string longer than the base64 of the cap is over the cap.
  if (s.length > Math.ceil(maxBytes / 3) * 4) return { ok: false, error: s3Error(S3ErrorCode.OBJECT_TOO_LARGE, `The object is over the ${maxBytes}-byte limit set for this install. Nothing was sent.`, { reason: "max_object_bytes" }) };
  if (s.length % 4 !== 0 || !BASE64_RE.test(s)) return { ok: false, error: invalid("content_base64", "not_base64", "content_base64 must be standard base64 with padding") };
  const bytes = Uint8Array.from(Buffer.from(s, "base64"));
  const pad = s.endsWith("==") ? 2 : s.endsWith("=") ? 1 : 0;
  if (bytes.length !== (s.length / 4) * 3 - pad) return { ok: false, error: invalid("content_base64", "not_base64", "content_base64 must be standard base64 with padding") };
  if (bytes.length > maxBytes) return { ok: false, error: s3Error(S3ErrorCode.OBJECT_TOO_LARGE, `The object is over the ${maxBytes}-byte limit set for this install. Nothing was sent.`, { reason: "max_object_bytes" }) };
  return { ok: true, value: bytes };
}

const one = (v: string | string[] | undefined): string | undefined => (Array.isArray(v) ? v[0] : v);

/** The bucket a call names: a name that passes the bucket rule. Whether the binding admits it is judged after the binding is read. */
function bucketField(v: unknown): Parsed<string> {
  if (!bucketOk(v)) return { ok: false, error: invalid("bucket", "bad_bucket", "bucket is required: the name of one bucket the install is bound to") };
  return { ok: true, value: v };
}

/** The region a call names, when it names one: a region label. Whether it is bound is judged after the binding is read. */
function regionField(v: unknown): Parsed<string | undefined> {
  if (v === undefined) return { ok: true, value: undefined };
  if (!regionOk(v)) return { ok: false, error: invalid("region", "bad_region", "region is a region such as eu-west-1, one of the regions the install is bound to") };
  return { ok: true, value: v };
}

/** The bucket and the region of a body, in that order of refusal. */
function target(b: Record<string, unknown>): Parsed<{ bucket: string; region: string | undefined }> {
  const bucket = bucketField(b["bucket"]);
  if (!bucket.ok) return bucket;
  const region = regionField(b["region"]);
  if (!region.ok) return region;
  return { ok: true, value: { bucket: bucket.value, region: region.value } };
}

// ---- plans ------------------------------------------------------------------------------------------------------------------

/** One planned call: the S3 request, how to read its answer, and what the audit event may say. */
type Plan = {
  operation: Operation;
  /** The bucket the call names, and the region when it names one. */
  bucket: string;
  region?: string;
  /** The key the call names, for the audit hash. */
  key?: string;
  /** The path the call reaches inside the bucket, unencoded: `/<bucket>/<key>` or `/<bucket>`. */
  pathOf: (bucket: string) => string;
  request: (host: string, bucket: string) => SendRequest;
  /** The bytes the call sends, for the audit event. */
  sentBytes: number;
  answer: (res: SendResult) => { status: number; body: unknown; bytes: number } | RouteError;
};
type Spec = { operation: Operation; plan: (req: BffRequest, s: InstallSettings) => Parsed<Plan> };

const unreadable = (res: SendResult): RouteError => roleError("S3's answer could not be read.", 502, "K9O_UPSTREAM_UNAVAILABLE", { status: res.status });

const SPECS: ReadonlyArray<{ method: "GET" | "POST"; path: string; spec: Spec }> = [
  {
    method: "POST",
    path: "/objects/put",
    spec: {
      operation: "put",
      plan: (req, s) => {
        const b = req.body;
        if (!isObj(b)) return { ok: false, error: invalid("body", "not_an_object", "a JSON object body is required") };
        const key = keyField(b, s);
        if (!key.ok) return key;
        const t = target(b);
        if (!t.ok) return t;
        const ct = b["content_type"] === undefined ? CONTENT_TYPE_DEFAULT : validContentType(b["content_type"]);
        if (ct === null) return { ok: false, error: invalid("content_type", "bad_content_type", "content_type must be a type/subtype with optional parameters, at most 255 characters") };
        const bytes = bytesField(b, s.maxObjectBytes);
        if (!bytes.ok) return bytes;
        return {
          ok: true,
          value: {
            operation: "put",
            bucket: t.value.bucket,
            ...(t.value.region !== undefined ? { region: t.value.region } : {}),
            key: key.value,
            pathOf: (bucket) => `/${bucket}/${key.value}`,
            sentBytes: bytes.value.length,
            request: (host, bucket) => ({ method: "PUT", url: objectUrl(host, bucket, key.value), headers: { "content-type": ct }, ...(bytes.value.length > 0 ? { body: bytes.value } : {}) }),
            answer: (res) => (res.status >= 200 && res.status <= 299 ? { status: 200, body: { etag: objectMeta(res.headers).etag }, bytes: 0 } : unreadable(res)),
          },
        };
      },
    },
  },
  {
    method: "POST",
    path: "/objects/get",
    spec: {
      operation: "get",
      plan: (req, s) => {
        const b = req.body;
        if (!isObj(b)) return { ok: false, error: invalid("body", "not_an_object", "a JSON object body is required") };
        const key = keyField(b, s);
        if (!key.ok) return key;
        const t = target(b);
        if (!t.ok) return t;
        return {
          ok: true,
          value: {
            operation: "get",
            bucket: t.value.bucket,
            ...(t.value.region !== undefined ? { region: t.value.region } : {}),
            key: key.value,
            pathOf: (bucket) => `/${bucket}/${key.value}`,
            sentBytes: 0,
            request: (host, bucket) => ({ method: "GET", url: objectUrl(host, bucket, key.value) }),
            answer: (res) => {
              if (res.status === 404) return s3Error(S3ErrorCode.OBJECT_NOT_FOUND, "The object was not found.");
              const bad = statusError(res.status);
              if (bad !== null) return bad;
              if (res.status !== 200) return unreadable(res);
              if (res.body.length > s.maxObjectBytes) return s3Error(S3ErrorCode.OBJECT_TOO_LARGE, `The object is over the ${s.maxObjectBytes}-byte limit set for this install. It was not returned.`, { reason: "max_object_bytes" });
              const m = objectMeta(res.headers);
              return { status: 200, body: { content_base64: Buffer.from(res.body).toString("base64"), content_type: m.content_type, etag: m.etag, size: res.body.length }, bytes: res.body.length };
            },
          },
        };
      },
    },
  },
  {
    method: "POST",
    path: "/objects/head",
    spec: {
      operation: "head",
      plan: (req, s) => {
        const b = req.body;
        if (!isObj(b)) return { ok: false, error: invalid("body", "not_an_object", "a JSON object body is required") };
        const key = keyField(b, s);
        if (!key.ok) return key;
        const t = target(b);
        if (!t.ok) return t;
        return {
          ok: true,
          value: {
            operation: "head",
            bucket: t.value.bucket,
            ...(t.value.region !== undefined ? { region: t.value.region } : {}),
            key: key.value,
            pathOf: (bucket) => `/${bucket}/${key.value}`,
            sentBytes: 0,
            request: (host, bucket) => ({ method: "HEAD", url: objectUrl(host, bucket, key.value) }),
            answer: (res) => {
              if (res.status === 404) return { status: 200, body: { exists: false, size: null, etag: null, content_type: null, last_modified: null }, bytes: 0 };
              const bad = statusError(res.status);
              if (bad !== null) return bad;
              if (res.status !== 200) return unreadable(res);
              const m = objectMeta(res.headers);
              return { status: 200, body: { exists: true, size: m.sizeHeader, etag: m.etag, content_type: m.content_type, last_modified: m.last_modified }, bytes: 0 };
            },
          },
        };
      },
    },
  },
  {
    method: "POST",
    path: "/objects/delete",
    spec: {
      operation: "delete",
      plan: (req, s) => {
        const b = req.body;
        if (!isObj(b)) return { ok: false, error: invalid("body", "not_an_object", "a JSON object body is required") };
        const key = keyField(b, s);
        if (!key.ok) return key;
        const t = target(b);
        if (!t.ok) return t;
        return {
          ok: true,
          value: {
            operation: "delete",
            bucket: t.value.bucket,
            ...(t.value.region !== undefined ? { region: t.value.region } : {}),
            key: key.value,
            pathOf: (bucket) => `/${bucket}/${key.value}`,
            sentBytes: 0,
            request: (host, bucket) => ({ method: "DELETE", url: objectUrl(host, bucket, key.value) }),
            answer: (res) => (res.status >= 200 && res.status <= 299 ? { status: 200, body: { ok: true }, bytes: 0 } : unreadable(res)),
          },
        };
      },
    },
  },
  {
    method: "GET",
    path: "/objects",
    spec: {
      operation: "list",
      plan: (req, s) => {
        const t = target({ bucket: one(req.query["bucket"]), region: one(req.query["region"]) });
        if (!t.ok) return t;
        const rawPrefix = one(req.query["prefix"]);
        const prefix = rawPrefix ?? s.objectPrefix;
        if (prefixProblem(prefix) !== null || byteLength(prefix) > KEY_MAX_BYTES) return { ok: false, error: invalid("prefix", "bad_prefix", "prefix must be at most 1024 bytes of UTF-8 with no control character, no leading or doubled slash, no backslash and no . or .. segment") };
        if (!prefix.startsWith(s.objectPrefix)) return { ok: false, error: roleError("The prefix is outside the object prefix set for this install. Nothing was sent.", 403, "K9O_ACCESS_DENIED", { reason: "key_outside_prefix" }) };
        const rawToken = one(req.query["continuation_token"]);
        if (rawToken !== undefined && pageToken(rawToken) === null) return { ok: false, error: invalid("continuation_token", "bad_token", "continuation_token is the next_token of an earlier page, at most 1024 printable characters") };
        const rawMax = one(req.query["max_keys"]);
        if (rawMax !== undefined && (!/^[1-9][0-9]{0,3}$/.test(rawMax) || Number(rawMax) > LIST_PAGE_MAX)) return { ok: false, error: invalid("max_keys", "bad_max_keys", `max_keys must be a whole number from 1 to ${LIST_PAGE_MAX}`) };
        const maxKeys = rawMax === undefined ? 100 : Number(rawMax);
        return {
          ok: true,
          value: {
            operation: "list",
            bucket: t.value.bucket,
            ...(t.value.region !== undefined ? { region: t.value.region } : {}),
            pathOf: (bucket) => `/${bucket}`,
            sentBytes: 0,
            request: (host, bucket) => ({ method: "GET", url: listUrl(host, bucket, { prefix, ...(rawToken !== undefined ? { continuationToken: rawToken } : {}), maxKeys }) }),
            answer: (res) => {
              const bad = statusError(res.status);
              if (bad !== null) return bad;
              if (res.status !== 200) return unreadable(res);
              try {
                const text = new TextDecoder("utf-8", { fatal: true }).decode(res.body);
                const l = parseListing(text);
                if (l === null) return unreadable(res);
                return { status: 200, body: { entries: l.entries, is_truncated: l.is_truncated, next_token: l.next_token, skipped: l.skipped }, bytes: res.body.length };
              } catch (e) {
                if (e instanceof XmlRefused || e instanceof TypeError) return roleError("S3's answer could not be read.", 502, "K9O_UPSTREAM_UNAVAILABLE", { status: res.status, reason: "answer_unreadable" });
                throw e;
              }
            },
          },
        };
      },
    },
  },
];

const denied = (message: string, reason: string): RouteError => roleError(`${message} Nothing was sent.`, 403, "K9O_ACCESS_DENIED", { reason });

/** The path of `/<bucket>/` filled in for each pattern of `*`, or the bound prefixes of that bucket under an allow-list. */
function prefixesOf(d: Destination, bucket: string): string[] {
  if (d.scope.kind === "allow_list") return d.scope.pathPrefixes.filter((p) => p.startsWith(`/${bucket}/`));
  return d.scope.pathPatterns.map((p) => p.replace("{bucket}", bucket));
}

/** Is this path inside one of the prefixes, as the platform reads it: an object path under a prefix, or the bucket path for a listing. */
function admitted(prefixes: readonly string[], path: string, bucketPath: boolean): boolean {
  return prefixes.some((p) => (bucketPath ? path === p || path === p.slice(0, -1) : path.startsWith(p) && path.length > p.length));
}

/**
 * Where a planned call goes, judged against the binding: the bucket must be on the allow-list (or, under `*`, any name that
 * passed the bucket rule), the region one of the bound hosts, the owner account pinned, and the path inside the prefixes the
 * binding admits. The platform checks all of it again before it signs.
 */
function resolve(d: Destination, plan: Pick<Plan, "bucket" | "region" | "pathOf" | "operation">): { host: string } | RouteError {
  if (d.scope.kind === "allow_list" && !d.scope.buckets.includes(plan.bucket)) return denied("This bucket is not one the install is bound to.", "bucket_not_allowed");
  const host = hostFor(d, plan.region);
  if ("status" in host) return host;
  if (d.ownerAccount === null) return denied("The key has no account pinned. Bind it again in the Console.", "owner_account_unbound");
  if (!admitted(prefixesOf(d, plan.bucket), plan.pathOf(plan.bucket), plan.operation === "list")) return denied("This path is outside what the install's binding admits.", "path_outside_patterns");
  return { host: host.host };
}

/** The bound host a call goes to: the one named by `region`, or the only one bound. */
function hostFor(d: Destination, region: string | undefined): { host: string } | RouteError {
  if (region === undefined) {
    if (d.hosts.length === 1) return { host: d.hosts[0]!.host };
    return invalid("region", "region_required", "region is required: the install is bound to more than one region");
  }
  const h = d.hosts.find((x) => x.region === region);
  return h === undefined ? denied("This region is not one the install is bound to.", "region_not_bound") : { host: h.host };
}

async function runOperation(spec: Spec, req: BffRequest, deps: RouteDeps): Promise<BffResponse> {
  const settings = await deps.settings.read().catch(() => undefined);
  if (settings === undefined) return refuse(503, "settings_unavailable", "The install settings could not be read. Nothing was sent.");

  const planned = spec.plan(req, settings);
  if (!planned.ok) return failure(planned.error);
  const plan = planned.value;

  const dest = await deps.destination.read().catch((): { state: "unavailable" } => ({ state: "unavailable" }));
  if (dest.state === "unbound") return failure(notBound());
  if (dest.state !== "bound") return refuse(503, "destination_unavailable", "The binding this install was given could not be read. Nothing was sent.");

  const where = resolve(dest.destination, plan);
  if ("status" in where) return failure(where);

  const limited = await countCall(deps, settings.outboundRateLimitPerMinute);
  if (limited !== undefined) return limited;

  const result = await callS3(deps.send, plan.request(where.host, plan.bucket));
  const answered = result.ok ? plan.answer(result.res) : result.error;
  const okAnswer = "body" in answered ? answered : undefined;
  try {
    await deps.audit?.({
      operation: plan.operation,
      outcome: result.outcome,
      bytes: plan.sentBytes + (okAnswer?.bytes ?? 0),
      bucket: plan.bucket,
      ...(plan.key !== undefined ? { keyHash: await keyHash(plan.key) } : {}),
    });
  } catch {
    // Best effort: the audit's failure never fails the call.
  }
  if (okAnswer === undefined) return failure(answered as RouteError);
  return { status: okAnswer.status, body: okAnswer.body };
}

/** `GET /buckets`: the buckets a call may name. Under an allow-list it answers from the binding; under `*` it is one service listing. */
export async function listBuckets(req: BffRequest, deps: RouteDeps): Promise<BffResponse> {
  const region = regionField(one(req.query["region"]));
  if (!region.ok) return failure(region.error);
  const dest = await deps.destination.read().catch((): { state: "unavailable" } => ({ state: "unavailable" }));
  if (dest.state === "unbound") return failure(notBound());
  if (dest.state !== "bound") return refuse(503, "destination_unavailable", "The binding this install was given could not be read. Nothing was sent.");
  const d = dest.destination;
  const regions = d.hosts.map((h) => h.region);
  if (d.scope.kind === "allow_list") return { status: 200, body: { scope: "allow_list", buckets: [...d.scope.buckets], regions, skipped: 0 } };

  const settings = await deps.settings.read().catch(() => undefined);
  if (settings === undefined) return refuse(503, "settings_unavailable", "The install settings could not be read. Nothing was sent.");
  const host = hostFor(d, region.value);
  if ("status" in host) return failure(host);
  if (d.ownerAccount === null) return failure(denied("The key has no account pinned. Bind it again in the Console.", "owner_account_unbound"));
  const limited = await countCall(deps, settings.outboundRateLimitPerMinute);
  if (limited !== undefined) return limited;

  const result = await callS3(deps.send, { method: "GET", url: serviceUrl(host.host) });
  let answered: { status: number; body: unknown; bytes: number } | RouteError;
  if (!result.ok) answered = result.error;
  else {
    const bad = statusError(result.res.status);
    if (bad !== null) answered = bad;
    else if (result.res.status !== 200) answered = unreadable(result.res);
    else answered = bucketNames(result.res, regions);
  }
  try {
    await deps.audit?.({ operation: "buckets", outcome: result.outcome, bytes: result.ok ? result.res.body.length : 0 });
  } catch {
    // Best effort.
  }
  return "body" in answered ? { status: answered.status, body: answered.body } : failure(answered);
}

/** The platform's answer to the service listing under `*`: `{ "buckets": [names] }`. Names outside the bucket rule are counted, not shown. */
function bucketNames(res: SendResult, regions: string[]): { status: number; body: unknown; bytes: number } | RouteError {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(res.body));
  } catch {
    return unreadable(res);
  }
  const list = isObj(parsed) ? parsed["buckets"] : undefined;
  if (!Array.isArray(list) || !list.every((n) => typeof n === "string")) return unreadable(res);
  const names = (list as string[]).filter(bucketOk);
  return { status: 200, body: { scope: "wildcard", buckets: names, regions, skipped: list.length - names.length }, bytes: res.body.length };
}

/** What the Console's connection page shows: the binding and the install's S3 settings. Makes no S3 call and counts nothing. */
export async function connectionStatus(deps: Pick<RouteDeps, "settings" | "destination" | "nowMs">): Promise<BffResponse> {
  const dest = await deps.destination.read().catch((): { state: "unavailable" } => ({ state: "unavailable" }));
  if (dest.state === "unavailable") return refuse(503, "destination_unavailable", "The credential binding could not be read.");
  const s = await deps.settings.read().catch(() => undefined);
  const checkedAt = new Date((deps.nowMs ?? Date.now)()).toISOString();
  const settings = s === undefined ? null : { object_prefix: s.objectPrefix, max_object_bytes: s.maxObjectBytes, outbound_rate_limit_per_minute: s.outboundRateLimitPerMinute };
  if (dest.state === "unbound") return { status: 200, body: { bound: false, scope: null, buckets: null, path_patterns: null, owner_account: null, regions: [], checked_at: checkedAt, settings } };
  const d = dest.destination;
  return {
    status: 200,
    body: {
      bound: true,
      scope: d.scope.kind,
      buckets: d.scope.kind === "allow_list" ? [...d.scope.buckets] : null,
      path_patterns: d.scope.kind === "wildcard" ? [...d.scope.pathPatterns] : null,
      owner_account: d.ownerAccount,
      regions: d.hosts.map((h) => h.region),
      checked_at: checkedAt,
      settings,
    },
  };
}

export const ROUTES: readonly Route[] = [
  ...SPECS.map(({ method, path, spec }): Route => ({ method, path, run: (req, deps) => runOperation(spec, req, deps) })),
  { method: "GET", path: "/buckets", run: (req, deps) => listBuckets(req, deps) },
  { method: "GET", path: "/connection", run: (_req, deps) => connectionStatus(deps) },
];

/**
 * One handler per path (`k9o.bff` keys by path only) that switches on the method. Every route first needs a verified operator
 * with an admin role: the host enforces the manifest's `min_role`, and this checks the verified roles again and fails closed.
 */
export function registerRoutes(bff: BffNamespace, routes: readonly Route[], depsFor: DepsFor): void {
  const byPath = new Map<string, Map<string, Route>>();
  for (const r of routes) {
    const m = byPath.get(r.path) ?? new Map<string, Route>();
    m.set(r.method, r);
    byPath.set(r.path, m);
  }
  for (const [path, methods] of byPath) {
    bff.handle(path, async (req, ctx): Promise<BffResponse> => {
      const route = methods.get(req.method.toUpperCase());
      if (route === undefined) return refuse(405, "METHOD_NOT_ALLOWED", `${req.method} is not served on ${path}`);
      if (req.operator === undefined) return refuse(401, "OPERATOR_REQUIRED", "this route needs a signed-in operator");
      if (!req.operator.roles.some((r) => ADMIN_ROLES.has(r))) return refuse(403, "FORBIDDEN", "this route needs the project role PROJECT_ADMIN");
      if (route.method === "POST" && req.body !== null && req.body !== undefined && Buffer.byteLength(JSON.stringify(req.body), "utf8") > OPERATOR_BFF_MAX_BYTES) {
        return refuse(413, "REQUEST_TOO_LARGE", "the request body is over the 1 MiB limit for a request to this route");
      }
      try {
        return await route.run(req, await depsFor(ctx));
      } catch {
        // Never echo what was thrown: it could hold a body.
        return refuse(500, "INTERNAL_ERROR", "the request could not be completed");
      }
    });
  }
}
