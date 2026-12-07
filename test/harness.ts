/**
 * Shared test harness: the routes mounted on the real `k9o.bff` namespace with a fake `credentials.send`, an in-memory
 * counter table and fixed settings and binding. Nothing here reaches a network.
 */
import { createExtensionClient, type BffRequest, type DispatchContext } from "@k9o/extension-runtime";
import type { AuditEvent } from "../src/audit.ts";
import type { SendRequest, SendResult } from "../src/credentials.ts";
import type { Destination, DestinationState } from "../src/destination.ts";
import { ROUTES, registerRoutes, type RouteDeps } from "../src/routes.ts";
import type { InstallSettings } from "../src/settings.ts";

export const NOW = Date.parse("2026-11-30T12:00:30.000Z");
export const MINUTE = Math.floor(NOW / 60_000);
export const ctx: DispatchContext = { kind: "bff", client: {} };
export const ADMIN = { sub: "usr_1", roles: ["PROJECT_ADMIN"], org_id: "o", project_id: "p", request_id: "r" };
export const BUCKET = "acme-prod";
export const HOST = "s3.eu-west-1.amazonaws.com";
export const BASE = `https://${HOST}/${BUCKET}`;
export const OTHER_BUCKET = "acme-archive";
export const OWNER = "123456789012";

export const SETTINGS: InstallSettings = { objectPrefix: "", maxObjectBytes: 524288, outboundRateLimitPerMinute: 60 };
/** The destination answer for an allow-list of two buckets on one regional host, owner pinned. */
export const BOUND: DestinationState = {
  state: "bound",
  destination: {
    hosts: [{ region: "eu-west-1", host: HOST }],
    scope: { kind: "allow_list", buckets: [BUCKET, OTHER_BUCKET], pathPrefixes: [`/${BUCKET}/`, `/${OTHER_BUCKET}/`] },
    ownerAccount: OWNER,
  },
};
/** The allow-list binding with some of its parts replaced. */
export const bound = (over: Partial<Destination>): DestinationState => ({ state: "bound", destination: { ...(BOUND as { destination: Destination }).destination, ...over } });
/** The same binding as `*` with the manifest's one pattern. */
export const WILDCARD: DestinationState = {
  state: "bound",
  destination: { hosts: [{ region: "eu-west-1", host: HOST }], scope: { kind: "wildcard", pathPatterns: ["/{bucket}/"] }, ownerAccount: OWNER },
};

export class KErr extends Error {
  constructor(readonly code: string, readonly context: Record<string, unknown> = {}) {
    super(code);
  }
}

export const bytes = (s: string): Uint8Array => new TextEncoder().encode(s);
export const ok = (status: number, headers: Record<string, string> = {}, body: Uint8Array | string = new Uint8Array(0)): SendResult => ({
  status,
  headers,
  body: typeof body === "string" ? bytes(body) : body,
});

export function fakeTables(opts: { failQuery?: boolean; failUpsert?: boolean } = {}) {
  const store = new Map<number, number>();
  return {
    store,
    tables: {
      async query(_t: string, f?: Record<string, unknown>) {
        if (opts.failQuery) throw new Error("db down");
        const b = Number(f?.["minute_bucket"]);
        return { rows: store.has(b) ? [{ minute_bucket: b, count: store.get(b) }] : [] };
      },
      async upsert(_t: string, row: Record<string, unknown>) {
        if (opts.failUpsert) throw new Error("db down");
        store.set(Number(row["minute_bucket"]), Number(row["count"]));
        return { rowCount: 1 };
      },
      async delete(_t: string, f: Record<string, unknown>) {
        store.delete(Number(f["minute_bucket"]));
        return {};
      },
    },
  };
}

export function mount(
  answers: Array<SendResult | Error> = [ok(200)],
  o: {
    settings?: InstallSettings | undefined;
    destination?: DestinationState;
    destinationThrows?: boolean;
    tables?: ReturnType<typeof fakeTables>;
    audit?: (e: AuditEvent) => Promise<void>;
  } = {},
) {
  const sent: SendRequest[] = [];
  let i = 0;
  const send = async (req: SendRequest): Promise<SendResult> => {
    sent.push(req);
    const a = answers[Math.min(i++, answers.length - 1)]!;
    if (a instanceof Error) throw a;
    return a;
  };
  const t = o.tables ?? fakeTables();
  const audits: AuditEvent[] = [];
  const settings = "settings" in o ? o.settings : SETTINGS;
  const reads = { settings: 0, destination: 0 };
  const deps: RouteDeps = {
    send,
    tables: t.tables,
    settings: { read: async () => (reads.settings++, settings) },
    destination: {
      read: async () => {
        reads.destination++;
        if (o.destinationThrows) throw new Error("boom");
        return o.destination ?? BOUND;
      },
    },
    nowMs: () => NOW,
    audit: o.audit ?? (async (e) => void audits.push(e)),
  };
  const bff = createExtensionClient({ context: { pluginToken: "t", baseUrl: "http://127.0.0.1:0", projectId: "p", projectSlug: "p" } }).bff;
  registerRoutes(bff, ROUTES, () => deps);
  return { bff, sent, deps, t, audits, reads };
}
export type M = ReturnType<typeof mount>;

const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * One request. A call names its bucket (a field of the body, or `bucket` in the query of the list): this helper adds
 * `acme-prod` when the call does not name one, unless `raw` is set, so a test about one thing need not repeat it.
 */
export async function call(m: M, method: string, path: string, body: unknown = null, opts: { query?: Record<string, string | string[]>; operator?: BffRequest["operator"] | null; raw?: boolean } = {}) {
  const operator = opts.operator === undefined ? ADMIN : opts.operator;
  const objectRoute = path === "/objects" || path.startsWith("/objects/");
  let query = opts.query ?? {};
  let b = body;
  if (opts.raw !== true && objectRoute) {
    if (method === "GET" && query["bucket"] === undefined) query = { ...query, bucket: BUCKET };
    if (method === "POST" && isRec(b) && !("bucket" in b)) b = { ...b, bucket: BUCKET };
  }
  const req: BffRequest = { path, params: {}, method, query, headers: {}, body: b, ...(operator !== null ? { operator } : {}) };
  return m.bff.dispatch(req, ctx);
}

export const errOf = (r: { body?: unknown }): { code: string; message: string; context?: Record<string, unknown> } => (r.body as { error: { code: string; message: string; context?: Record<string, unknown> } }).error;
export const b64 = (s: string | Uint8Array): string => Buffer.from(typeof s === "string" ? bytes(s) : s).toString("base64");

export const listXml = (entries: Array<{ key: string; size?: string; lm?: string; etag?: string }>, o: { truncated?: boolean; token?: string; extra?: string } = {}): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${BUCKET}</Name><Prefix></Prefix><KeyCount>${entries.length}</KeyCount><MaxKeys>1000</MaxKeys><IsTruncated>${o.truncated === true ? "true" : "false"}</IsTruncated>${o.token !== undefined ? `<NextContinuationToken>${o.token}</NextContinuationToken>` : ""}${entries
    .map((e) => `<Contents><Key>${e.key}</Key><LastModified>${e.lm ?? "2026-11-25T10:00:00.000Z"}</LastModified><ETag>&quot;${e.etag ?? "d41d8cd98f00b204e9800998ecf8427e"}&quot;</ETag><Size>${e.size ?? "3"}</Size><StorageClass>STANDARD</StorageClass></Contents>`)
    .join("")}${o.extra ?? ""}</ListBucketResult>`;
