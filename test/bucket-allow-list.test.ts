/**
 * The bucket is chosen per call, inside what the installer bound: an allow-list of 1 to 16 buckets, or `*` with the
 * manifest's path patterns. The owner account is pinned by the platform and read here; the extension never sets the owner
 * header. Nothing here reaches a network.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { manifest } from "../manifest.ts";
import { parseDestination } from "../src/destination.ts";
import { BASE, BOUND, BUCKET, bound, HOST, OTHER_BUCKET, OWNER, WILDCARD, call, errOf, fakeTables, listXml, mount, ok, b64 } from "./harness.ts";

const DEST = { role: "aws-s3", hosts: [HOST], pathPrefixes: [`/${BUCKET}/`, `/${OTHER_BUCKET}/`], variables: { bucket: [BUCKET, OTHER_BUCKET] }, pathPatterns: null, ownerAccount: OWNER };
const WILD = { role: "aws-s3", hosts: [HOST], pathPrefixes: [], variables: { bucket: "*" }, pathPatterns: ["/{bucket}/"], ownerAccount: OWNER };
const names = (n: number): string[] => Array.from({ length: n }, (_, i) => `bucket-${String(i).padStart(2, "0")}`);
const prefixesOf = (b: string[]): string[] => b.map((x) => `/${x}/`);

const ROUTES_FOR_BUCKET = [
  ["POST", "/objects/put", { key: "a", content_base64: "" }],
  ["POST", "/objects/get", { key: "a" }],
  ["POST", "/objects/head", { key: "a" }],
  ["POST", "/objects/delete", { key: "a" }],
  ["GET", "/objects", null],
] as const;

describe("the destination read: the allow-list, `*`, the owner and the hosts, as the platform answers them", () => {
  test("an allow-list is an array of buckets; the owner account and the hosts come with it", () => {
    const s = parseDestination(DEST);
    expect(s).toEqual({
      state: "bound",
      destination: {
        hosts: [{ region: "eu-west-1", host: HOST }],
        scope: { kind: "allow_list", buckets: [BUCKET, OTHER_BUCKET], pathPrefixes: [`/${BUCKET}/`, `/${OTHER_BUCKET}/`] },
        ownerAccount: OWNER,
      },
    });
  });

  test("16 buckets are read, 17 are not", () => {
    const sixteen = names(16);
    expect(parseDestination({ ...DEST, pathPrefixes: prefixesOf(sixteen), variables: { bucket: sixteen } }).state).toBe("bound");
    const seventeen = names(17);
    expect(parseDestination({ ...DEST, pathPrefixes: prefixesOf(seventeen), variables: { bucket: seventeen } }).state).toBe("unavailable");
    expect(parseDestination({ ...DEST, variables: { bucket: [] } }).state).toBe("unavailable");
  });

  test("a bucket given as a bare string, a repeated bucket, a bucket outside the rule, or one with no prefix are refused", () => {
    for (const bucket of [BUCKET, [BUCKET, BUCKET], [BUCKET, "Acme"], [BUCKET, "a/b"], [BUCKET, 5], null]) {
      expect([JSON.stringify(bucket), parseDestination({ ...DEST, variables: { bucket } }).state]).toEqual([JSON.stringify(bucket), "unavailable"]);
    }
    expect(parseDestination({ ...DEST, pathPrefixes: [`/${BUCKET}/`] }).state).toBe("unavailable");
  });

  test("`*` needs its path patterns; an allow-list carries none", () => {
    const w = parseDestination(WILD);
    expect(w).toEqual({ state: "bound", destination: { hosts: [{ region: "eu-west-1", host: HOST }], scope: { kind: "wildcard", pathPatterns: ["/{bucket}/"] }, ownerAccount: OWNER } });
    for (const pathPatterns of [null, [], ["/{bucket}/", "/{bucket}/", "/{bucket}/", "/{bucket}/", "/{bucket}/"], ["/acme/"], ["/{bucket}"], ["/{bucket}/../x/"], ["/{bucket}/{bucket}/"], [5]]) {
      expect([JSON.stringify(pathPatterns), parseDestination({ ...WILD, pathPatterns }).state]).toEqual([JSON.stringify(pathPatterns), "unavailable"]);
    }
    expect(parseDestination({ ...DEST, pathPatterns: ["/{bucket}/"] }).state).toBe("unavailable");
    expect(parseDestination({ ...WILD, variables: { bucket: "**" } }).state).toBe("unavailable");
  });

  test("the owner account is 12 digits or null; a read with no owner field is refused", () => {
    expect(parseDestination({ ...DEST, ownerAccount: null })).toMatchObject({ state: "bound", destination: { ownerAccount: null } });
    for (const ownerAccount of ["1234", "12345678901a", 123456789012, "1234567890123"]) {
      expect([String(ownerAccount), parseDestination({ ...DEST, ownerAccount }).state]).toEqual([String(ownerAccount), "unavailable"]);
    }
    const { ownerAccount: _drop, ...noOwner } = DEST;
    expect(parseDestination(noOwner).state).toBe("unavailable");
  });

  test("1 to 4 regional hosts, each once", () => {
    const hosts = ["s3.eu-west-1.amazonaws.com", "s3.us-east-1.amazonaws.com", "s3.ap-south-1.amazonaws.com", "s3.eu-central-1.amazonaws.com"];
    const four = parseDestination({ ...DEST, hosts });
    expect(four).toMatchObject({ state: "bound" });
    if (four.state === "bound") expect(four.destination.hosts.map((h) => h.region)).toEqual(["eu-west-1", "us-east-1", "ap-south-1", "eu-central-1"]);
    expect(parseDestination({ ...DEST, hosts: [...hosts, "s3.eu-north-1.amazonaws.com"] }).state).toBe("unavailable");
    expect(parseDestination({ ...DEST, hosts: [hosts[0], hosts[0]] }).state).toBe("unavailable");
    expect(parseDestination({ ...DEST, hosts: [] }).state).toBe("unavailable");
  });
});

describe("the allow-list: the bucket is named in each call and must be on the bind", () => {
  for (const [method, path, body] of ROUTES_FOR_BUCKET) {
    test(`${method} ${path}: a bucket that is not on the allow-list is refused with the platform's error shape, nothing is sent or counted`, async () => {
      for (const bucket of ["other-bucket", `${BUCKET}-evil`, "acme", `${BUCKET}-2`, BUCKET.toUpperCase()]) {
        const m = mount([ok(200, {}, "x")]);
        const r = await call(m, method, path, method === "POST" ? { ...(body as object), bucket } : null, { query: method === "GET" ? { bucket } : {}, raw: true });
        const e = errOf(r);
        expect([bucket, r.status, e.code, e.context]).toEqual([bucket, bucket === BUCKET.toUpperCase() ? 400 : 403, bucket === BUCKET.toUpperCase() ? "S3_CONNECTOR_INVALID_REQUEST" : "K9O_ACCESS_DENIED", bucket === BUCKET.toUpperCase() ? { field: "bucket", reason: "bad_bucket" } : { reason: "bucket_not_allowed" }]);
        expect(typeof e.message).toBe("string");
        expect(JSON.stringify(r.body)).not.toContain(`"${bucket}"`);
        expect(m.sent).toEqual([]);
        expect(m.t.store.size).toBe(0);
        expect(m.audits).toEqual([]);
      }
    });

    test(`${method} ${path}: a call with no bucket, or one that is not a name, is a 400 before the binding is read`, async () => {
      for (const bucket of [undefined, "", 5, null, ["a"], { a: 1 }, "a/b", "x".repeat(64)]) {
        const m = mount([ok(200, {}, "x")]);
        const q = method === "GET" ? (bucket === undefined ? {} : { bucket: bucket as string }) : {};
        const r = await call(m, method, path, method === "POST" ? { ...(body as object), ...(bucket === undefined ? {} : { bucket }) } : null, { query: q, raw: true });
        expect([String(bucket), r.status, errOf(r).code, errOf(r).context?.["field"]]).toEqual([String(bucket), 400, "S3_CONNECTOR_INVALID_REQUEST", "bucket"]);
        expect([m.sent.length, m.reads.destination]).toEqual([0, 0]);
      }
    });
  }

  test("one client, many buckets: each call goes to the bucket it names, in turn", async () => {
    const m = mount([ok(200, { etag: '"e1"' }), ok(200, {}, "hello"), ok(204), ok(200, { etag: '"e2"' })]);
    await call(m, "POST", "/objects/put", { bucket: BUCKET, key: "a.txt", content_base64: b64("x") });
    await call(m, "POST", "/objects/get", { bucket: OTHER_BUCKET, key: "b.txt" });
    await call(m, "POST", "/objects/delete", { bucket: BUCKET, key: "c.txt" });
    await call(m, "POST", "/objects/put", { bucket: OTHER_BUCKET, key: "d.txt", content_base64: b64("y") });
    expect(m.sent.map((s) => `${s.method} ${s.url}`)).toEqual([
      `PUT https://${HOST}/${BUCKET}/a.txt`,
      `GET https://${HOST}/${OTHER_BUCKET}/b.txt`,
      `DELETE https://${HOST}/${BUCKET}/c.txt`,
      `PUT https://${HOST}/${OTHER_BUCKET}/d.txt`,
    ]);
    expect(m.audits.map((a) => a.bucket)).toEqual([BUCKET, OTHER_BUCKET, BUCKET, OTHER_BUCKET]);
  });

  test("a list names its bucket in the query and goes to that bucket's path", async () => {
    const m = mount([ok(200, {}, listXml([])), ok(200, {}, listXml([]))]);
    await call(m, "GET", "/objects", null, { query: { bucket: OTHER_BUCKET, max_keys: "5" }, raw: true });
    await call(m, "GET", "/objects", null, { query: { bucket: BUCKET }, raw: true });
    expect(m.sent.map((s) => s.url)).toEqual([`https://${HOST}/${OTHER_BUCKET}?list-type=2&max-keys=5`, `${BASE}?list-type=2&max-keys=100`]);
  });

  test("the allow-list is read on every call: a bucket removed from the bind is refused on the next call", async () => {
    let current = BOUND;
    const m = mount([ok(200, {}, "x")]);
    (m.deps as { destination: { read(): Promise<typeof BOUND> } }).destination = { read: async () => current };
    expect((await call(m, "POST", "/objects/get", { bucket: OTHER_BUCKET, key: "a" })).status).toBe(200);
    current = bound({ scope: { kind: "allow_list", buckets: [BUCKET], pathPrefixes: [`/${BUCKET}/`] } });
    const r = await call(m, "POST", "/objects/get", { bucket: OTHER_BUCKET, key: "a" });
    expect([r.status, errOf(r).context]).toEqual([403, { reason: "bucket_not_allowed" }]);
    expect(m.sent).toHaveLength(1);
  });

  test("the request never names the owner header; the platform adds it", async () => {
    const m = mount([ok(200, { etag: '"e"' }), ok(200, {}, "x"), ok(200, {}, listXml([]))]);
    await call(m, "POST", "/objects/put", { key: "a", content_base64: "", "x-amz-expected-bucket-owner": "999999999999", headers: { "x-amz-expected-bucket-owner": "999999999999" } });
    await call(m, "POST", "/objects/get", { key: "a" });
    await call(m, "GET", "/objects");
    for (const s of m.sent) expect(Object.keys(s.headers ?? {}).map((h) => h.toLowerCase())).not.toContain("x-amz-expected-bucket-owner");
    expect(JSON.stringify(m.sent)).not.toContain("999999999999");
  });
});

describe("`*`: any bucket the credential's account owns, inside the manifest's path patterns", () => {
  test("any bucket that passes the bucket rule is sent to, with and without being named in a list", async () => {
    const m = mount([ok(200, {}, "x"), ok(200, {}, "x")], { destination: WILDCARD });
    expect((await call(m, "POST", "/objects/get", { bucket: "never-heard-of-it", key: "a" })).status).toBe(200);
    expect((await call(m, "POST", "/objects/get", { bucket: "another-one.example", key: "a" })).status).toBe(200);
    expect(m.sent.map((s) => s.url)).toEqual([`https://${HOST}/never-heard-of-it/a`, `https://${HOST}/another-one.example/a`]);
  });

  test("a name that fails the bucket rule is a 400 even under `*`", async () => {
    for (const bucket of ["Acme", "a..b", "xn--ab", "192.168.0.1", "a/b", "ab", "acme-s3alias"]) {
      const m = mount([ok(200, {}, "x")], { destination: WILDCARD });
      const r = await call(m, "POST", "/objects/get", { bucket, key: "a" }, { raw: true });
      expect([bucket, r.status, errOf(r).code]).toEqual([bucket, 400, "S3_CONNECTOR_INVALID_REQUEST"]);
      expect(m.sent).toEqual([]);
    }
  });

  test("the patterns still bound the path: a fixed segment after {bucket} admits that folder and nothing else", async () => {
    const dest = bound({ scope: { kind: "wildcard", pathPatterns: ["/{bucket}/reports/"] } });
    const m = mount([ok(200, {}, "x"), ok(200, {}, "x")], { destination: dest });
    expect((await call(m, "POST", "/objects/get", { bucket: "any-bucket", key: "reports/q3.pdf" })).status).toBe(200);
    const bad = await call(m, "POST", "/objects/get", { bucket: "any-bucket", key: "secrets/x" });
    expect([bad.status, errOf(bad).code, errOf(bad).context]).toEqual([403, "K9O_ACCESS_DENIED", { reason: "path_outside_patterns" }]);
    expect(m.sent.map((s) => s.url)).toEqual([`https://${HOST}/any-bucket/reports/q3.pdf`]);
  });

  test("`*` without patterns is not a binding the extension will use", async () => {
    const m = mount([ok(200, {}, "x")], { destination: { state: "unavailable" } });
    const r = await call(m, "POST", "/objects/get", { bucket: "any-bucket", key: "a" });
    expect([r.status, errOf(r).code]).toEqual([503, "destination_unavailable"]);
    expect(m.sent).toEqual([]);
  });
});

describe("the owner pin", () => {
  test("a binding with no owner account sends nothing and says why; a binding with one sends", async () => {
    const noOwner = bound({ ownerAccount: null });
    const m = mount([ok(200, {}, "x")], { destination: noOwner });
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code, errOf(r).context]).toEqual([403, "K9O_ACCESS_DENIED", { reason: "owner_account_unbound" }]);
    expect(m.sent).toEqual([]);
    expect(m.t.store.size).toBe(0);
    const good = mount([ok(200, {}, "x")]);
    expect((await call(good, "POST", "/objects/get", { key: "a" })).status).toBe(200);
  });

  test("the platform's own owner refusal is named, not hidden", async () => {
    const e = Object.assign(new Error("x"), { code: "K9O_ACCESS_DENIED", context: { reason: "credential_destination_refused", detail: "owner_account_unbound" } });
    const m = mount([e]);
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).context]).toEqual([403, { reason: "owner_account_unbound" }]);
  });

  test("the connection answer carries the owner account, the scope and the buckets", async () => {
    const a = await call(mount(), "GET", "/connection");
    expect(a.body).toEqual({
      bound: true, scope: "allow_list", buckets: [BUCKET, OTHER_BUCKET], path_patterns: null, owner_account: OWNER, regions: ["eu-west-1"],
      checked_at: "2026-11-30T12:00:30.000Z", settings: { object_prefix: "", max_object_bytes: 524288, outbound_rate_limit_per_minute: 60 },
    });
    const w = await call(mount([ok(200)], { destination: WILDCARD }), "GET", "/connection");
    expect(w.body).toMatchObject({ bound: true, scope: "wildcard", buckets: null, path_patterns: ["/{bucket}/"], owner_account: OWNER });
    const u = await call(mount([ok(200)], { destination: { state: "unbound" } }), "GET", "/connection");
    expect(u.body).toMatchObject({ bound: false, scope: null, buckets: null, path_patterns: null, owner_account: null, regions: [] });
  });
});

describe("regions: up to four bound hosts, the call names one when there is more than one", () => {
  const two = (): typeof BOUND =>
    bound({ hosts: [{ region: "eu-west-1", host: HOST }, { region: "us-east-1", host: "s3.us-east-1.amazonaws.com" }], scope: { kind: "allow_list", buckets: [BUCKET], pathPrefixes: [`/${BUCKET}/`] } });

  test("one bound host needs no region; naming it is allowed", async () => {
    const m = mount([ok(200, {}, "x"), ok(200, {}, "x")]);
    await call(m, "POST", "/objects/get", { key: "a" });
    await call(m, "POST", "/objects/get", { key: "a", region: "eu-west-1" });
    expect(m.sent.map((s) => new URL(s.url).host)).toEqual([HOST, HOST]);
  });

  test("two bound hosts: the call names the region, and a missing or unbound region is refused", async () => {
    const m = mount([ok(200, {}, "x")], { destination: two() });
    expect((await call(m, "POST", "/objects/get", { key: "a", region: "us-east-1" })).status).toBe(200);
    expect(new URL(m.sent[0]!.url).host).toBe("s3.us-east-1.amazonaws.com");
    const missing = await call(m, "POST", "/objects/get", { key: "a" });
    expect([missing.status, errOf(missing).code, errOf(missing).context]).toEqual([400, "S3_CONNECTOR_INVALID_REQUEST", { field: "region", reason: "region_required" }]);
    const unbound = await call(m, "POST", "/objects/get", { key: "a", region: "ap-south-1" });
    expect([unbound.status, errOf(unbound).code, errOf(unbound).context]).toEqual([403, "K9O_ACCESS_DENIED", { reason: "region_not_bound" }]);
    for (const region of ["EU-west-1", "eu-west-1.evil.example", 5, ""]) {
      const r = await call(m, "POST", "/objects/get", { key: "a", region });
      expect([String(region), r.status, errOf(r).context?.["field"]]).toEqual([String(region), 400, "region"]);
    }
    expect(m.sent).toHaveLength(1);
  });
});

describe("buckets.list: from the bind under an allow-list, from the account under `*`", () => {
  test("an allow-list answers from the binding with no S3 call, no count and no audit event", async () => {
    const m = mount([ok(200)]);
    const r = await call(m, "GET", "/buckets");
    expect([r.status, r.body]).toEqual([200, { scope: "allow_list", buckets: [BUCKET, OTHER_BUCKET], regions: ["eu-west-1"], skipped: 0 }]);
    expect([m.sent.length, m.t.store.size, m.audits.length]).toEqual([0, 0, 0]);
  });

  test("`*` makes the service listing: GET / with no query, and reads the names the platform returns", async () => {
    const m = mount([ok(200, { "content-type": "application/json" }, JSON.stringify({ buckets: ["acme-a", "acme-b"] }))], { destination: WILDCARD });
    const r = await call(m, "GET", "/buckets");
    expect([r.status, r.body]).toEqual([200, { scope: "wildcard", buckets: ["acme-a", "acme-b"], regions: ["eu-west-1"], skipped: 0 }]);
    expect([m.sent[0]!.method, m.sent[0]!.url, m.sent[0]!.headers, m.sent[0]!.body]).toEqual(["GET", `https://${HOST}/`, undefined, undefined]);
    expect(m.audits).toMatchObject([{ operation: "buckets", outcome: "200", bytes: expect.any(Number) }]);
    expect(m.t.store.get(Math.floor(Date.parse("2026-11-30T12:00:30.000Z") / 60_000))).toBe(1);
  });

  test("`*`: a name that fails the bucket rule is skipped and counted; an empty or malformed answer is a 502; a 403 is S3_CONNECTOR_ACCESS_DENIED", async () => {
    const bad = mount([ok(200, {}, JSON.stringify({ buckets: ["acme-a", "Bad_Name"] }))], { destination: WILDCARD });
    expect((await call(bad, "GET", "/buckets")).body).toEqual({ scope: "wildcard", buckets: ["acme-a"], regions: ["eu-west-1"], skipped: 1 });
    for (const body of ["", "not json", "{}", JSON.stringify({ buckets: "x" }), JSON.stringify({ buckets: [5] })]) {
      const m = mount([ok(200, {}, body)], { destination: WILDCARD });
      const r = await call(m, "GET", "/buckets");
      expect([body, r.status, errOf(r).code]).toEqual([body, 502, "K9O_UPSTREAM_UNAVAILABLE"]);
    }
    const denied = await call(mount([ok(403)], { destination: WILDCARD }), "GET", "/buckets");
    expect([denied.status, errOf(denied).code]).toEqual([502, "S3_CONNECTOR_ACCESS_DENIED"]);
  });

  test("unbound is the same 409; the caller needs the role", async () => {
    const r = await call(mount([ok(200)], { destination: { state: "unbound" } }), "GET", "/buckets");
    expect([r.status, errOf(r).context]).toEqual([409, { reason: "credential_not_bound" }]);
    const n = await call(mount(), "GET", "/buckets", null, { operator: null });
    expect(n.status).toBe(401);
  });
});

describe("no enable switches, and no signed-url path, anywhere", () => {
  const SWITCH = /\b(put|delete|sign|presign|write|upload)(_enabled|Enabled)\b|\b(enable|allow)_(put|delete|sign|write)\b/;

  test("the install settings are exactly the three limits; none is a switch or an on/off value", () => {
    const keys = (manifest.install_config ?? []).map((c) => c.key).sort();
    expect(keys).toEqual(["max_object_bytes", "object_prefix", "outbound_rate_limit_per_minute"]);
    for (const c of manifest.install_config ?? []) {
      expect([c.key, c.type === "boolean"]).toEqual([c.key, false]);
      expect([c.key, SWITCH.test(c.key)]).toEqual([c.key, false]);
    }
  });

  test("no file of the extension outside test/ names a switch", () => {
    const out: string[] = [];
    const walk = (dir: URL): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (["node_modules", ".git", "test", "static"].includes(e.name)) continue;
        const u = new URL(e.name + (e.isDirectory() ? "/" : ""), dir);
        if (e.isDirectory()) walk(u);
        else if (/\.(tsx?|md|ya?ml|sh|json|html)$/.test(e.name) && e.name !== "bun.lock") out.push(u.pathname);
      }
    };
    walk(new URL("../", import.meta.url));
    expect(out.length).toBeGreaterThan(15);
    for (const f of out) expect([f, SWITCH.test(readFileSync(f, "utf8"))]).toEqual([f, false]);
  });

  test("every operation is on once bound: put and delete answer without any setting being read for them", async () => {
    const m = mount([ok(200, { etag: '"e"' }), ok(204)]);
    expect((await call(m, "POST", "/objects/put", { key: "a", content_base64: "" })).status).toBe(200);
    expect((await call(m, "POST", "/objects/delete", { key: "a" })).status).toBe(200);
  });

  test("a presigned address is not offered: no route, no operation, and no audit field that could hold one", () => {
    expect((manifest.external_endpoints ?? []).some((e) => /presign|sign/i.test(e.path))).toBe(false);
    expect(readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8")).not.toMatch(/presign/i);
  });

  test("no call is written to a log from the function or the routes: a url, a signature or a body cannot reach one", () => {
    const files: string[] = [];
    for (const d of ["../src/", "../function/"]) {
      for (const e of readdirSync(new URL(d, import.meta.url), { withFileTypes: true })) if (e.isFile() && /\.tsx?$/.test(e.name)) files.push(new URL(`${d}${e.name}`, import.meta.url).pathname);
    }
    for (const f of files) expect([f, /\bconsole\.(log|info|warn|error|debug|trace)\b/.test(readFileSync(f, "utf8").replace(/^\s*(\*|\/\/).*$/gm, ""))]).toEqual([f, false]);
  });

  test("the audit event names the bucket and never a url, a host or a key", async () => {
    const m = mount([ok(200, {}, "hello")]);
    await call(m, "POST", "/objects/get", { bucket: OTHER_BUCKET, key: "private/customer-1234.txt" });
    const s = JSON.stringify(m.audits);
    expect(s).toContain(OTHER_BUCKET);
    expect(s).not.toMatch(/https?:|amazonaws|customer|private/);
  });
});

describe("a failed rate counter in a refused call: nothing is counted for a bucket the bind refuses", () => {
  test("a refusal by the allow-list does not use the call counter", async () => {
    const tables = fakeTables({ failQuery: true });
    const m = mount([ok(200)], { tables });
    const r = await call(m, "POST", "/objects/get", { bucket: "other-bucket", key: "a" }, { raw: true });
    expect([r.status, errOf(r).context]).toEqual([403, { reason: "bucket_not_allowed" }]);
  });
});
