/**
 * k9o-s3-connector: the routes, through the real `k9o.bff` namespace with a fake `credentials.send`.
 * Nothing here reaches a network, and nothing has been run against the vendor.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { manifest } from "../manifest.ts";
import { outboundCallPayload } from "../src/audit.ts";
import { ROUTES } from "../src/routes.ts";
import { BASE, BOUND, BUCKET, HOST, KErr, MINUTE, SETTINGS, b64, bytes, call, errOf, fakeTables, listXml, mount, ok, type M } from "./harness.ts";

const CLOSED_LIST_KEYS = ["list-type", "prefix", "continuation-token", "max-keys"];
const ETAG = '"d41d8cd98f00b204e9800998ecf8427e"';
const LM = "Tue, 25 Nov 2026 10:00:00 GMT";

/** The invariants every send must hold, whatever the route. */
function assertSendInvariants(m: M): void {
  for (const r of m.sent) {
    const u = new URL(r.url);
    expect(u.protocol).toBe("https:");
    expect(u.host).toBe(HOST);
    expect(u.username + u.password + u.hash).toBe("");
    // the bucket pin is the first segment, and an object call always names a key
    expect(u.pathname === `/${BUCKET}` || u.pathname.startsWith(`/${BUCKET}/`)).toBe(true);
    if (r.method !== "GET" || u.search === "") {
      expect(u.pathname).not.toBe(`/${BUCKET}/`);
      expect(u.pathname).not.toBe(`/${BUCKET}`);
    }
    // headers: content-type on a put, nothing else
    const names = Object.keys(r.headers ?? {}).map((h) => h.toLowerCase());
    expect(names.every((h) => h === "content-type")).toBe(true);
    if (r.method !== "PUT") expect(names).toEqual([]);
    // no query on an object path; only the closed keys on the bucket path
    if (u.pathname.startsWith(`/${BUCKET}/`)) expect(u.search).toBe("");
    else for (const k of u.searchParams.keys()) expect(CLOSED_LIST_KEYS).toContain(k);
    expect(["GET", "HEAD", "PUT", "DELETE"]).toContain(r.method);
  }
}

describe("the declared routes, openapi and the route table are one list", () => {
  const eps = (manifest.external_endpoints ?? []) as unknown as Array<{ method: string; path: string; auth: string; min_role?: string }>;
  const table = ROUTES.map((r) => `${r.method} ${r.path}`).sort();

  test("the manifest's endpoints are exactly the ROUTES table", () => {
    expect(eps.map((e) => `${e.method} ${e.path}`).sort()).toEqual(table);
    expect(table).toEqual(["GET /buckets", "GET /connection", "GET /objects", "POST /objects/delete", "POST /objects/get", "POST /objects/head", "POST /objects/put"]);
  });

  test("openapi.yaml documents the same operations", () => {
    const text = readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8");
    const ops: string[] = [];
    let path = "";
    for (const line of text.split("\n")) {
      const p = /^ {2}(\/[^:]*):\s*$/.exec(line);
      if (p) path = p[1]!;
      const m = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line);
      if (m && path !== "") ops.push(`${m[1]!.toUpperCase()} ${path}`);
    }
    expect(ops.sort()).toEqual(table);
  });

  test("every route is operator-jwt and PROJECT_ADMIN", () => {
    for (const r of ROUTES) {
      const e = eps.find((x) => x.method === r.method && x.path === r.path);
      expect([r.path, e?.auth, e?.min_role]).toEqual([r.path, "operator-jwt", "PROJECT_ADMIN"]);
    }
  });
});

describe("callers", () => {
  test("no operator is 401, a viewer is 403, and nothing is sent", async () => {
    const m = mount();
    const a = await call(m, "POST", "/objects/get", { key: "a" }, { operator: null });
    expect([a.status, errOf(a).code]).toEqual([401, "OPERATOR_REQUIRED"]);
    const b = await call(m, "POST", "/objects/get", { key: "a" }, { operator: { sub: "u", roles: ["PROJECT_VIEWER"], org_id: "o", project_id: "p", request_id: "r" } });
    expect([b.status, errOf(b).code]).toEqual([403, "FORBIDDEN"]);
    expect(m.sent).toEqual([]);
    expect(m.reads.settings + m.reads.destination).toBe(0);
  });

  test("a method the path does not serve is 405", async () => {
    const m = mount();
    expect((await call(m, "GET", "/objects/put")).status).toBe(405);
    expect((await call(m, "POST", "/objects")).status).toBe(405);
    expect(m.sent).toEqual([]);
  });

  test("a body over 1 MiB is refused before anything runs", async () => {
    const m = mount();
    const r = await call(m, "POST", "/objects/put", { key: "a", content_base64: "A".repeat(1024 * 1024 + 1) });
    expect([r.status, errOf(r).code]).toEqual([413, "REQUEST_TOO_LARGE"]);
    expect(m.sent).toEqual([]);
  });
});

describe("put", () => {
  test("one PUT to the bound bucket with the bytes and the content type, and the etag back", async () => {
    const m = mount([ok(200, { etag: ETAG, "content-length": "0" })]);
    const r = await call(m, "POST", "/objects/put", { key: "reports/2026/q3.pdf", content_base64: b64("hello"), content_type: "application/pdf" });
    expect([r.status, r.body]).toEqual([200, { etag: "d41d8cd98f00b204e9800998ecf8427e" }]);
    expect(m.sent).toHaveLength(1);
    const s = m.sent[0]!;
    expect([s.method, s.url, s.headers]).toEqual(["PUT", `${BASE}/reports/2026/q3.pdf`, { "content-type": "application/pdf" }]);
    expect(Buffer.from(s.body!).toString()).toBe("hello");
    assertSendInvariants(m);
  });

  test("the content type defaults to application/octet-stream, and an empty object is sent without a body", async () => {
    const m = mount([ok(200, { etag: ETAG })]);
    await call(m, "POST", "/objects/put", { key: "empty.bin", content_base64: "" });
    expect(m.sent[0]!.headers).toEqual({ "content-type": "application/octet-stream" });
    expect(m.sent[0]!.body).toBeUndefined();
  });

  test("a put sets content-type and nothing else: no content-length, no copy, grant or ACL header, whatever the body names", async () => {
    const m = mount([ok(200, { etag: ETAG })]);
    await call(m, "POST", "/objects/put", {
      key: "a",
      content_base64: b64("x"),
      headers: { "x-amz-copy-source": "/other/key", "x-amz-acl": "public-read", "content-length": "1" },
      "x-amz-copy-source": "/other/key",
      "x-amz-grant-read": "id=1",
      "x-amz-website-redirect-location": "https://example.invalid/",
    });
    expect(m.sent[0]!.headers).toEqual({ "content-type": "application/octet-stream" });
    assertSendInvariants(m);
  });

  test("a bad content type is refused, and so is a header-injection attempt", async () => {
    for (const ct of ["text", "text/plain\r\nx-amz-acl: public-read", "a/b;c", "", 5, "x".repeat(300) + "/y"]) {
      const m = mount();
      const r = await call(m, "POST", "/objects/put", { key: "a", content_base64: "", content_type: ct });
      expect([r.status, errOf(r).code, errOf(r).context?.["field"]]).toEqual([400, "S3_CONNECTOR_INVALID_REQUEST", "content_type"]);
      expect(m.sent).toEqual([]);
    }
  });

  test("the size cap: over max_object_bytes is refused before any call, at the cap it is sent", async () => {
    const m = mount([ok(200, { etag: ETAG })], { settings: { ...SETTINGS, maxObjectBytes: 10 } });
    const over = await call(m, "POST", "/objects/put", { key: "a", content_base64: b64(new Uint8Array(11)) });
    expect([over.status, errOf(over).code]).toEqual([413, "S3_CONNECTOR_OBJECT_TOO_LARGE"]);
    expect(m.sent).toEqual([]);
    const at = await call(m, "POST", "/objects/put", { key: "a", content_base64: b64(new Uint8Array(10)) });
    expect(at.status).toBe(200);
    expect(m.sent).toHaveLength(1);
  });

  test("the platform's own ceiling: 524288 bytes pass, 524289 do not, and a huge string is refused without being decoded", async () => {
    const m = mount([ok(200, { etag: ETAG })]);
    expect((await call(m, "POST", "/objects/put", { key: "a", content_base64: b64(new Uint8Array(524288)) })).status).toBe(200);
    const over = await call(m, "POST", "/objects/put", { key: "a", content_base64: b64(new Uint8Array(524289)) });
    expect([over.status, errOf(over).code]).toEqual([413, "S3_CONNECTOR_OBJECT_TOO_LARGE"]);
    expect(m.sent).toHaveLength(1);
  });

  test("content_base64 must be canonical standard base64", async () => {
    for (const v of ["abc", "a b=", "YQ=", "YQ===", "Y-Q=", "=YQ=", 12, null, undefined]) {
      const m = mount();
      const r = await call(m, "POST", "/objects/put", { key: "a", content_base64: v });
      expect([v, r.status, errOf(r).code]).toEqual([v, 400, "S3_CONNECTOR_INVALID_REQUEST"]);
      expect(m.sent).toEqual([]);
    }
  });

  test("a platform body-cap refusal is a 413, not a leak of the platform's text", async () => {
    const m = mount([new KErr("K9O_INVALID_FIELD_VALUE", { reason: "too_large" })]);
    const r = await call(m, "POST", "/objects/put", { key: "a", content_base64: b64("x") });
    expect([r.status, errOf(r).code, errOf(r).context]).toEqual([413, "S3_CONNECTOR_OBJECT_TOO_LARGE", { reason: "send_body_cap" }]);
  });
});

describe("get", () => {
  test("one GET; the answer is the bytes as base64, the content type, the etag without quotes and the size", async () => {
    const body = Uint8Array.from([0, 255, 1, 254, 128]);
    const m = mount([ok(200, { "content-type": "application/octet-stream", etag: ETAG, "last-modified": LM, "x-amz-request-id": "R", "x-amz-meta-secret": "no" }, body)]);
    const r = await call(m, "POST", "/objects/get", { key: "dir/file name.bin" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ content_base64: b64(body), content_type: "application/octet-stream", etag: "d41d8cd98f00b204e9800998ecf8427e", size: 5 });
    expect([m.sent[0]!.method, m.sent[0]!.url, m.sent[0]!.body, m.sent[0]!.headers]).toEqual(["GET", `${BASE}/dir/file%20name.bin`, undefined, undefined]);
    assertSendInvariants(m);
  });

  test("a vendor header that is not in the grammar comes back as null, never as sent", async () => {
    const m = mount([ok(200, { "content-type": "text/html\r\nSet-Cookie: x", etag: "not an etag!" }, "x")]);
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect(r.body).toEqual({ content_base64: b64("x"), content_type: null, etag: null, size: 1 });
  });

  test("a 404 is S3_CONNECTOR_OBJECT_NOT_FOUND, and the vendor's error body is not passed on", async () => {
    const m = mount([ok(404, { "content-type": "application/xml" }, "<Error><Code>NoSuchKey</Code><Message>secret detail</Message></Error>")]);
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code]).toEqual([404, "S3_CONNECTOR_OBJECT_NOT_FOUND"]);
    expect(JSON.stringify(r.body)).not.toContain("secret detail");
  });

  test("an object over max_object_bytes is not returned", async () => {
    const m = mount([ok(200, { "content-type": "text/plain" }, "0123456789A")], { settings: { ...SETTINGS, maxObjectBytes: 10 } });
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code]).toEqual([413, "S3_CONNECTOR_OBJECT_TOO_LARGE"]);
    expect(JSON.stringify(r.body)).not.toContain("0123456789");
  });

  test("the platform's response cap is a 413", async () => {
    const m = mount([new KErr("K9O_UPSTREAM_UNAVAILABLE", { reason: "response_too_large" })]);
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code, errOf(r).context]).toEqual([413, "S3_CONNECTOR_OBJECT_TOO_LARGE", { reason: "response_too_large" }]);
  });
});

describe("head", () => {
  test("one HEAD; existence, size, etag, content type and last modified (as ISO 8601 UTC)", async () => {
    const m = mount([ok(200, { "content-length": "1234", etag: ETAG, "content-type": "text/plain; charset=utf-8", "last-modified": LM })]);
    const r = await call(m, "POST", "/objects/head", { key: "a/b.txt" });
    expect(r.body).toEqual({ exists: true, size: 1234, etag: "d41d8cd98f00b204e9800998ecf8427e", content_type: "text/plain; charset=utf-8", last_modified: "2026-11-25T10:00:00.000Z" });
    expect([m.sent[0]!.method, m.sent[0]!.url]).toEqual(["HEAD", `${BASE}/a/b.txt`]);
    assertSendInvariants(m);
  });

  test("a 404 is exists: false, not an error", async () => {
    const m = mount([ok(404)]);
    const r = await call(m, "POST", "/objects/head", { key: "nope" });
    expect([r.status, r.body]).toEqual([200, { exists: false, size: null, etag: null, content_type: null, last_modified: null }]);
  });

  test("a head answer gets the same validation as a get: size, etag, content type and date are each null when malformed", async () => {
    for (const size of ["-1", "1e3", "12abc", "99999999999999999999", " 5"]) {
      const m = mount([ok(200, { "content-length": size, etag: "x y", "content-type": "bad", "last-modified": "yesterday" })]);
      const r = await call(m, "POST", "/objects/head", { key: "a" });
      expect([size, r.body]).toEqual([size, { exists: true, size: null, etag: null, content_type: null, last_modified: null }]);
    }
  });

  test("a 403 is S3_CONNECTOR_ACCESS_DENIED", async () => {
    const r = await call(mount([ok(403)]), "POST", "/objects/head", { key: "a" });
    expect([r.status, errOf(r).code]).toEqual([502, "S3_CONNECTOR_ACCESS_DENIED"]);
  });
});

describe("delete", () => {
  test("one DELETE and ok: true", async () => {
    const m = mount([ok(204)]);
    const r = await call(m, "POST", "/objects/delete", { key: "old/a.txt" });
    expect([r.status, r.body]).toEqual([200, { ok: true }]);
    expect([m.sent[0]!.method, m.sent[0]!.url]).toEqual(["DELETE", `${BASE}/old/a.txt`]);
    assertSendInvariants(m);
  });

  test("put and delete run with only the three remaining settings present: no switch is read", async () => {
    expect(Object.keys(SETTINGS).sort()).toEqual(["maxObjectBytes", "objectPrefix", "outboundRateLimitPerMinute"]);
    const p = mount([ok(200, { etag: ETAG })]);
    const put = await call(p, "POST", "/objects/put", { key: "a", content_base64: "" });
    expect([put.status, p.sent.length, p.sent[0]!.method]).toEqual([200, 1, "PUT"]);
    const d = mount([ok(204)]);
    const del = await call(d, "POST", "/objects/delete", { key: "a" });
    expect([del.status, del.body, d.sent.length, d.sent[0]!.method]).toEqual([200, { ok: true }, 1, "DELETE"]);
  });
});

describe("keys", () => {
  const BAD: Array<[string, unknown]> = [
    ["empty", ""],
    ["leading slash", "/a"],
    ["doubled slash", "a//b"],
    ["trailing slash", "a/"],
    ["dot segment", "a/./b"],
    ["dot-dot segment", "a/../b"],
    ["only dot", "."],
    ["only dot-dot", ".."],
    ["backslash", "a\\b"],
    ["NUL", "a" + String.fromCharCode(0) + "b"],
    ["newline", "a\nb"],
    ["tab", "a\tb"],
    ["DEL", "a" + String.fromCharCode(0x7f)],
    ["C1 control", "a" + String.fromCharCode(0x85)],
    ["line separator", "a" + String.fromCharCode(0x2028)],
    ["lone surrogate", "a" + String.fromCharCode(0xd800)],
    ["1025 bytes", "k".repeat(1025)],
    ["342 three-byte characters (1026 bytes)", String.fromCharCode(0x20ac).repeat(342)],
    ["a number", 5],
    ["null", null],
    ["an object", { a: 1 }],
    ["an array", ["a"]],
  ];

  for (const route of ["put", "get", "head", "delete"] as const) {
    test(`${route} refuses every bad key before reading the binding or sending anything`, async () => {
      for (const [name, key] of BAD) {
        const m = mount([ok(200)]);
        const r = await call(m, "POST", `/objects/${route}`, { key, content_base64: "" });
        expect([name, r.status, errOf(r).code, errOf(r).context?.["field"]]).toEqual([name, 400, "S3_CONNECTOR_INVALID_REQUEST", "key"]);
        expect([name, m.sent.length, m.reads.destination]).toEqual([name, 0, 0]);
        // the refusal names a fixed word, never the key
        expect(JSON.stringify(r.body)).not.toContain("a\\\\b");
      }
    });
  }

  test("a missing key, a missing body and a non-object body never build a url", async () => {
    for (const route of ["put", "get", "head", "delete"] as const) {
      for (const body of [{}, null, "key", ["a"], 5]) {
        const m = mount([ok(200)]);
        const r = await call(m, "POST", `/objects/${route}`, body);
        expect(r.status).toBe(400);
        expect(m.sent).toEqual([]);
      }
    }
  });

  test("a key of exactly 1024 bytes passes, 1024 bytes of multi-byte characters pass", async () => {
    const m = mount([ok(200, {}, "x"), ok(200, {}, "x")]);
    expect((await call(m, "POST", "/objects/get", { key: "k".repeat(1024) })).status).toBe(200);
    const euro = String.fromCharCode(0x20ac);
    expect((await call(m, "POST", "/objects/get", { key: euro.repeat(341) + "k" })).status).toBe(200);
  });

  test("a key is percent-encoded once: slash kept, space, percent, quote, star and non-ASCII encoded; a literal %2F stays %252F", async () => {
    const m = mount([ok(200, {}, "x")]);
    const euro = String.fromCharCode(0x20ac);
    const keys = ["a b/c%2Fd/e'f(g)*h!/i" + euro, "a%2e%2e/b", "..a/b..", ".hidden", "CAPS/lower", "q?x=1#y"];
    for (const key of keys) await call(m, "POST", "/objects/get", { key });
    expect(m.sent.map((s) => s.url.slice(BASE.length))).toEqual([
      "/a%20b/c%252Fd/e%27f%28g%29%2Ah%21/i%E2%82%AC",
      "/a%252e%252e/b",
      "/..a/b..",
      "/.hidden",
      "/CAPS/lower",
      "/q%3Fx%3D1%23y",
    ]);
    // a percent-encoded dot or slash in a key is data, never an operator: the path the platform reads has no dot segment and no query
    for (const s of m.sent) {
      const u = new URL(s.url);
      expect(u.search).toBe("");
      expect(u.pathname.split("/").slice(1).some((seg) => seg === "." || seg === ".." || seg === "")).toBe(false);
    }
    assertSendInvariants(m);
  });

  test("the host is the binding's: a request that names its own host, url or endpoint is ignored", async () => {
    const m = mount([ok(200, {}, "x")]);
    await call(m, "POST", "/objects/get", { key: "a", host: "evil.example.invalid", url: "https://evil.example.invalid/x", endpoint: "http://169.254.169.254/", account: "999999999999" });
    expect(m.sent[0]!.url).toBe(`${BASE}/a`);
  });

  test("a sibling-bucket name or a case variant in the key is just a key under the bound bucket", async () => {
    const m = mount([ok(200, {}, "x")]);
    await call(m, "POST", "/objects/get", { key: `${BUCKET}-evil/a` });
    await call(m, "POST", "/objects/get", { key: `../${BUCKET}/a` }); // refused: dot segment
    await call(m, "POST", "/objects/get", { key: BUCKET.toUpperCase() });
    expect(m.sent.map((s) => s.url)).toEqual([`${BASE}/${BUCKET}-evil/a`, `${BASE}/${BUCKET.toUpperCase()}`]);
  });
});

describe("object_prefix", () => {
  const withPrefix = (objectPrefix: string) => ({ settings: { ...SETTINGS, objectPrefix } });

  test("a key must start with it, for every key route", async () => {
    for (const route of ["put", "get", "head", "delete"] as const) {
      const m = mount([ok(200, {}, "x")], withPrefix("tenant-a/"));
      const out = await call(m, "POST", `/objects/${route}`, { key: "tenant-b/x", content_base64: "" });
      expect([route, out.status, errOf(out).code, errOf(out).context]).toEqual([route, 403, "K9O_ACCESS_DENIED", { reason: "key_outside_prefix" }]);
      expect(m.sent).toEqual([]);
      const inside = await call(m, "POST", `/objects/${route}`, { key: "tenant-a/x", content_base64: "" });
      expect([route, (inside.status ?? 200) < 300]).toEqual([route, true]);
    }
  });

  test("a list defaults to the prefix, and a list prefix outside it is refused", async () => {
    const m = mount([ok(200, {}, listXml([]))], withPrefix("tenant-a/"));
    const none = await call(m, "GET", "/objects");
    expect(none.status).toBe(200);
    expect(new URL(m.sent[0]!.url).searchParams.get("prefix")).toBe("tenant-a/");
    const out = await call(m, "GET", "/objects", null, { query: { prefix: "tenant-b/" } });
    expect([out.status, errOf(out).context]).toEqual([403, { reason: "key_outside_prefix" }]);
    const inside = await call(m, "GET", "/objects", null, { query: { prefix: "tenant-a/2026/" } });
    expect(inside.status).toBe(200);
    expect(m.sent).toHaveLength(2);
  });
});

describe("list", () => {
  test("one GET on the bucket path with list-type=2 and max-keys, no prefix by default", async () => {
    const m = mount([ok(200, { "content-type": "application/xml" }, listXml([{ key: "a/one.txt", size: "10" }, { key: "two.txt", size: "0", etag: "abc-2" }]))]);
    const r = await call(m, "GET", "/objects");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      entries: [
        { key: "a/one.txt", size: 10, last_modified: "2026-11-25T10:00:00.000Z", etag: "d41d8cd98f00b204e9800998ecf8427e" },
        { key: "two.txt", size: 0, last_modified: "2026-11-25T10:00:00.000Z", etag: "abc-2" },
      ],
      is_truncated: false,
      next_token: null,
      skipped: 0,
    });
    expect([m.sent[0]!.method, m.sent[0]!.url]).toEqual(["GET", `${BASE}?list-type=2&max-keys=100`]);
    assertSendInvariants(m);
  });

  test("the prefix, the page token and max-keys are encoded into the closed query, and a page token comes back", async () => {
    const token = "1ueGcxLPRx1Tr/XYExHnhbYLgveDs2J/wm36Hy4vbOwM=";
    const m = mount([ok(200, {}, listXml([{ key: "p/a" }], { truncated: true, token })), ok(200, {}, listXml([{ key: "p/b" }]))]);
    const first = await call(m, "GET", "/objects", null, { query: { prefix: "p/ q&acl=1", max_keys: "1" } });
    expect((first.body as { next_token: string }).next_token).toBe(token);
    expect((first.body as { is_truncated: boolean }).is_truncated).toBe(true);
    const second = await call(m, "GET", "/objects", null, { query: { prefix: "p/", max_keys: "1", continuation_token: token } });
    expect((second.body as { is_truncated: boolean }).is_truncated).toBe(false);
    expect(m.sent[0]!.url).toBe(`${BASE}?list-type=2&prefix=p%2F%20q%26acl%3D1&max-keys=1`);
    expect(m.sent[1]!.url).toBe(`${BASE}?list-type=2&prefix=p%2F&continuation-token=1ueGcxLPRx1Tr%2FXYExHnhbYLgveDs2J%2Fwm36Hy4vbOwM%3D&max-keys=1`);
    assertSendInvariants(m);
  });

  test("any other query parameter on the request is ignored: nothing outside the four keys is ever built", async () => {
    const m = mount([ok(200, {}, listXml([]))]);
    await call(m, "GET", "/objects", null, { query: { acl: "", uploads: "", versionId: "x", versions: "", delimiter: "/", "start-after": "a", "fetch-owner": "true", "encoding-type": "url", "list-type": "1", tagging: "" } });
    expect(m.sent[0]!.url).toBe(`${BASE}?list-type=2&max-keys=100`);
  });

  test("bad max_keys, prefix and token are refused before any call", async () => {
    const queries: Array<Record<string, string>> = [
      { max_keys: "0" }, { max_keys: "1001" }, { max_keys: "abc" }, { max_keys: "-1" }, { max_keys: "1.5" }, { max_keys: "01" },
      { prefix: "/abs" }, { prefix: "a/../b" }, { prefix: "a\nb" }, { prefix: "x".repeat(1025) }, { prefix: "a//b" }, { prefix: "/" },
      { continuation_token: "has space" }, { continuation_token: "x".repeat(1025) }, { continuation_token: "tab\t" },
    ];
    for (const query of queries) {
      const m = mount([ok(200, {}, listXml([]))]);
      const r = await call(m, "GET", "/objects", null, { query });
      expect([JSON.stringify(query), r.status, errOf(r).code]).toEqual([JSON.stringify(query), 400, "S3_CONNECTOR_INVALID_REQUEST"]);
      expect(m.sent).toEqual([]);
    }
  });

  test("an entry key that cannot be shown is left out and counted, and the page is at most 1000 entries", async () => {
    const xml = listXml([{ key: "ok.txt" }, { key: "bad&#x85;key" }, { key: "" }]);
    const m = mount([ok(200, {}, xml)]);
    const r = await call(m, "GET", "/objects");
    expect((r.body as { entries: Array<{ key: string }>; skipped: number }).entries.map((e) => e.key)).toEqual(["ok.txt"]);
    expect((r.body as { skipped: number }).skipped).toBe(2);
    const many = listXml(Array.from({ length: 1001 }, (_v, i) => ({ key: `k${i}` })));
    const big = await call(mount([ok(200, {}, many)]), "GET", "/objects");
    expect([big.status, errOf(big).code]).toEqual([502, "K9O_UPSTREAM_UNAVAILABLE"]);
  });

  test("a hostile or malformed listing is a 502 and nothing of it is passed on", async () => {
    const bomb = `<?xml version="1.0"?><!DOCTYPE lol [<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;">]><ListBucketResult><Contents><Key>&b;</Key></Contents></ListBucketResult>`;
    const docs = [
      bomb,
      `<ListBucketResult><Contents><Key>&xxe;</Key></Contents></ListBucketResult>`,
      `<ListBucketResult><Contents><Key>a&#x1;b</Key></Contents></ListBucketResult>`,
      `<?xml version="1.0"?><?pi x?><ListBucketResult/>`,
      `<ListBucketResult><![CDATA[x]]></ListBucketResult>`,
      `<ListBucketResult><!-- c --></ListBucketResult>`,
      `<ListBucketResult><Contents><Key>a</Key></ListBucketResult>`,
      `<ListBucketResult>` + "<a>".repeat(20) + "</ListBucketResult>",
      `<Other/>`,
      "not xml at all",
      "",
      `<ListBucketResult>` + "<Contents><Key>a</Key></Contents>".repeat(25_000) + `</ListBucketResult>`,
      `<ListBucketResult><Contents><Key>` + "a".repeat(20_000) + `</Key></Contents></ListBucketResult>`,
      "x".repeat(600 * 1024),
    ];
    for (const d of docs) {
      const m = mount([ok(200, { "content-type": "application/xml" }, d)]);
      const r = await call(m, "GET", "/objects");
      expect([d.slice(0, 40), r.status, errOf(r).code]).toEqual([d.slice(0, 40), 502, "K9O_UPSTREAM_UNAVAILABLE"]);
      expect(JSON.stringify(r.body)).not.toContain("aaaaaaaaaa");
      expect(m.sent).toHaveLength(1);
    }
    // bytes that are not UTF-8
    const r = await call(mount([ok(200, {}, Uint8Array.from([0x3c, 0xff, 0xfe]))]), "GET", "/objects");
    expect(r.status).toBe(502);
  });

  test("predefined and numeric references decode once, so an entity-shaped key is not expanded twice", async () => {
    const m = mount([ok(200, {}, listXml([{ key: "a&amp;lt;b&#x41;&#66;" }]))]);
    const r = await call(m, "GET", "/objects");
    expect((r.body as { entries: Array<{ key: string }> }).entries[0]!.key).toBe("a&lt;bAB");
  });

  test("a token is only passed on when the listing is truncated", async () => {
    const m = mount([ok(200, {}, listXml([{ key: "a" }], { truncated: false, token: "stale" }))]);
    expect(((await call(m, "GET", "/objects")).body as { next_token: unknown }).next_token).toBeNull();
  });
});

describe("failures: one call, no retry, closed answers", () => {
  test("a 5xx is a 502 with the status only, and the call is made once", async () => {
    for (const status of [500, 502, 503, 504]) {
      const m = mount([ok(status, { "content-type": "application/xml" }, "<Error><Message>internal detail</Message></Error>"), ok(200, {}, "x")]);
      const r = await call(m, "POST", "/objects/get", { key: "a" });
      expect([status, r.status, errOf(r).code, errOf(r).context]).toEqual([status, 502, "K9O_UPSTREAM_UNAVAILABLE", { status }]);
      expect(JSON.stringify(r.body)).not.toContain("internal detail");
      expect(m.sent).toHaveLength(1);
    }
  });

  test("a 5xx on a put, a delete and a list is not retried either", async () => {
    for (const [route, body] of [["put", { key: "a", content_base64: "" }], ["delete", { key: "a" }]] as const) {
      const m = mount([ok(503), ok(200, { etag: ETAG })]);
      const r = await call(m, "POST", `/objects/${route}`, body);
      expect([route, r.status, m.sent.length]).toEqual([route, 502, 1]);
    }
    const l = mount([ok(500), ok(200, {}, listXml([]))]);
    expect([(await call(l, "GET", "/objects")).status, l.sent.length]).toEqual([502, 1]);
  });

  test("429 is S3_CONNECTOR_VENDOR_RATE_LIMITED, 401 and 403 are S3_CONNECTOR_ACCESS_DENIED, a redirect is a 502", async () => {
    expect(errOf(await call(mount([ok(429)]), "POST", "/objects/get", { key: "a" })).code).toBe("S3_CONNECTOR_VENDOR_RATE_LIMITED");
    for (const s of [401, 403]) expect(errOf(await call(mount([ok(s)]), "POST", "/objects/get", { key: "a" })).code).toBe("S3_CONNECTOR_ACCESS_DENIED");
    const r = await call(mount([ok(301, { location: "https://elsewhere.invalid/" })]), "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code]).toEqual([502, "K9O_UPSTREAM_UNAVAILABLE"]);
    expect(JSON.stringify(r.body)).not.toContain("elsewhere");
  });

  test("an unexpected 2xx on a get or a head is a 502, not an answer", async () => {
    expect((await call(mount([ok(206, {}, "x")]), "POST", "/objects/get", { key: "a" })).status).toBe(502);
    expect((await call(mount([ok(203)]), "POST", "/objects/head", { key: "a" })).status).toBe(502);
  });

  test("an unbound role, thrown by the send, is 409 K9O_STATE_CONFLICT credential_not_bound", async () => {
    const m = mount([new KErr("K9O_CREDENTIAL_ROLE_UNBOUND")]);
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code, errOf(r).context]).toEqual([409, "K9O_STATE_CONFLICT", { reason: "credential_not_bound" }]);
  });

  test("an unbound role, read from the binding, is the same 409 and nothing is sent or counted", async () => {
    const m = mount([ok(200)], { destination: { state: "unbound" } });
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code, errOf(r).context]).toEqual([409, "K9O_STATE_CONFLICT", { reason: "credential_not_bound" }]);
    expect(m.sent).toEqual([]);
    expect(m.t.store.size).toBe(0);
  });

  test("operation_refused and copy_source_refused from core are named, any other destination refusal is destination_refused", async () => {
    const cases: Array<[string, string]> = [["operation_refused", "operation_refused"], ["copy_source_refused", "copy_source_refused"], ["path_outside_prefix", "destination_refused"], ["host_not_bound", "destination_refused"], ["anything else", "destination_refused"]];
    for (const [detail, reason] of cases) {
      const m = mount([new KErr("K9O_ACCESS_DENIED", { role: "aws-s3", reason: "credential_destination_refused", detail })]);
      const r = await call(m, "POST", "/objects/get", { key: "a" });
      expect([detail, r.status, errOf(r).code, errOf(r).context]).toEqual([detail, 403, "K9O_ACCESS_DENIED", { reason }]);
    }
  });

  test("any other thrown error is a 502 with no part of what was thrown", async () => {
    const m = mount([new Error("connection reset: Authorization: AWS4-HMAC-SHA256 secret-body")]);
    const r = await call(m, "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code]).toEqual([502, "K9O_UPSTREAM_UNAVAILABLE"]);
    expect(JSON.stringify(r.body)).not.toMatch(/secret|AWS4|Authorization/);
  });

  test("a platform send-limit refusal is a 429", async () => {
    const r = await call(mount([new KErr("K9O_RATE_LIMITED")]), "POST", "/objects/get", { key: "a" });
    expect([r.status, errOf(r).code]).toEqual([429, "K9O_RATE_LIMITED"]);
  });

  test("settings that cannot be read refuse every route, and nothing is sent", async () => {
    for (const [method, route, body] of [["POST", "/objects/put", { key: "a", content_base64: "" }], ["POST", "/objects/get", { key: "a" }], ["POST", "/objects/head", { key: "a" }], ["POST", "/objects/delete", { key: "a" }], ["GET", "/objects", null]] as const) {
      const m = mount([ok(200)], { settings: undefined });
      const r = await call(m, method, route, body);
      expect([route, r.status, errOf(r).code]).toEqual([route, 503, "settings_unavailable"]);
      expect(m.sent).toEqual([]);
    }
  });

  test("a binding that cannot be read, or reads wrongly, refuses the call and nothing is sent", async () => {
    for (const o of [{ destination: { state: "unavailable" } as const }, { destinationThrows: true }]) {
      const m = mount([ok(200)], o);
      const r = await call(m, "POST", "/objects/get", { key: "a" });
      expect([r.status, errOf(r).code]).toEqual([503, "destination_unavailable"]);
      expect(m.sent).toEqual([]);
    }
  });
});

describe("the per-minute ceiling", () => {
  test("counts one per call, refuses at the limit without sending, and fails closed when the counter fails", async () => {
    const tables = fakeTables();
    const m = mount([ok(200, {}, "x")], { settings: { ...SETTINGS, outboundRateLimitPerMinute: 2 }, tables });
    expect((await call(m, "POST", "/objects/get", { key: "a" })).status).toBe(200);
    expect((await call(m, "POST", "/objects/get", { key: "a" })).status).toBe(200);
    const third = await call(m, "POST", "/objects/get", { key: "a" });
    expect([third.status, errOf(third).code]).toEqual([429, "K9O_RATE_LIMITED"]);
    expect(m.sent).toHaveLength(2);
    expect(tables.store.get(MINUTE)).toBe(2);

    for (const opts of [{ failQuery: true }, { failUpsert: true }]) {
      const bad = mount([ok(200, {}, "x")], { tables: fakeTables(opts) });
      const r = await call(bad, "POST", "/objects/get", { key: "a" });
      expect([r.status, errOf(r).code]).toEqual([503, "rate_counter_unavailable"]);
      expect(bad.sent).toEqual([]);
    }
  });

  test("a refused request is not counted, and -1 turns the ceiling off", async () => {
    const tables = fakeTables();
    const m = mount([ok(200, {}, "x")], { tables });
    await call(m, "POST", "/objects/get", { key: "" });
    expect(tables.store.size).toBe(0);
    const off = mount([ok(200, {}, "x")], { settings: { ...SETTINGS, outboundRateLimitPerMinute: -1 }, tables: fakeTables() });
    await call(off, "POST", "/objects/get", { key: "a" });
    expect(off.t.store.size).toBe(0);
  });
});

describe("settings come only from the install, never from a request", () => {
  test("a body that names a setting is ignored", async () => {
    const m = mount([ok(200, { etag: ETAG })], { settings: { ...SETTINGS, objectPrefix: "only/" } });
    const r = await call(m, "POST", "/objects/put", { key: "a", content_base64: "", object_prefix: "", max_object_bytes: 999999, outbound_rate_limit_per_minute: -1 });
    expect(r.status).toBe(403);
    const q = mount([ok(200, {}, "x")], { settings: { ...SETTINGS, objectPrefix: "only/" } });
    const g = await call(q, "POST", "/objects/get", { key: "other", object_prefix: "" });
    expect(g.status).toBe(403);
  });

  test("the settings are read on every call", async () => {
    const m = mount([ok(200, {}, "x")]);
    await call(m, "POST", "/objects/get", { key: "a" });
    await call(m, "POST", "/objects/get", { key: "a" });
    expect([m.reads.settings, m.reads.destination]).toEqual([2, 2]);
  });
});

describe("the audit event", () => {
  test("one event per call: operation, outcome, bytes and a key hash, never the key", async () => {
    const m = mount([ok(200, { etag: ETAG }), ok(200, {}, "hello"), ok(204)]);
    await call(m, "POST", "/objects/put", { key: "private/customer-1234.txt", content_base64: b64("12345678") });
    await call(m, "POST", "/objects/get", { key: "private/customer-1234.txt" });
    await call(m, "POST", "/objects/delete", { key: "private/customer-1234.txt" });
    expect(m.audits.map((a) => [a.operation, a.outcome, a.bytes])).toEqual([["put", "200", 8], ["get", "200", 5], ["delete", "204", 0]]);
    const hashes = new Set(m.audits.map((a) => a.keyHash));
    expect(hashes.size).toBe(1);
    expect([...hashes][0]).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.stringify(m.audits)).not.toMatch(/customer|private|\.txt/);
    expect(Object.keys(outboundCallPayload(m.audits[0]!)).sort()).toEqual(["bucket", "bytes", "key_hash", "operation", "outcome"]);
  });

  test("an unsent call is outcome unsent; a list has no key hash; a failing audit never changes the answer; a refusal writes none", async () => {
    const m = mount([new KErr("K9O_CREDENTIAL_ROLE_UNBOUND"), ok(200, {}, listXml([{ key: "a" }]))]);
    await call(m, "POST", "/objects/get", { key: "a" });
    await call(m, "GET", "/objects");
    expect(m.audits[0]).toMatchObject({ operation: "get", outcome: "unsent", bytes: 0 });
    expect(m.audits[1]!.operation).toBe("list");
    expect(m.audits[1]!.keyHash).toBeUndefined();
    const failing = mount([ok(200, {}, "x")], { audit: async () => { throw new Error("audit down"); } });
    expect((await call(failing, "POST", "/objects/get", { key: "a" })).status).toBe(200);
    const refused = mount();
    await call(refused, "POST", "/objects/get", { key: "" });
    expect(refused.audits).toEqual([]);
  });
});

describe("connection", () => {
  test("bound: the scope, the buckets, the regions and the owner of the binding, a check time and the settings; no S3 call and nothing counted", async () => {
    const m = mount();
    const r = await call(m, "GET", "/connection");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ bound: true, scope: "allow_list", buckets: [BUCKET, "acme-archive"], path_patterns: null, owner_account: "123456789012", regions: ["eu-west-1"], checked_at: "2026-11-30T12:00:30.000Z", settings: { object_prefix: "", max_object_bytes: 524288, outbound_rate_limit_per_minute: 60 } });
    expect(m.sent).toEqual([]);
    expect(m.t.store.size).toBe(0);
  });

  test("not bound: bound false and no bucket; unreadable settings are null; an unreadable binding is a 503", async () => {
    const a = await call(mount([ok(200)], { destination: { state: "unbound" } }), "GET", "/connection");
    expect(a.body).toMatchObject({ bound: false, scope: null, buckets: null, regions: [] });
    const b = await call(mount([ok(200)], { settings: undefined }), "GET", "/connection");
    expect(b.body).toMatchObject({ bound: true, settings: null });
    const c = await call(mount([ok(200)], { destination: { state: "unavailable" } }), "GET", "/connection");
    expect(c.status).toBe(503);
  });

  test("the binding fixture is the one the routes use", () => {
    expect(BOUND).toMatchObject({ state: "bound" });
  });
});
