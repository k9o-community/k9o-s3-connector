/**
 * The extension holds no credential and signs nothing: nothing under src/ may call the platform's key service (`kibo.`),
 * carry an `Authorization` header, or hold signing code. The platform signs each request (`credentials.send`).
 * function/config-reader.ts is outside src/ on purpose: it carries the platform's own per-dispatch token to two read-only
 * platform routes (the install's settings and the install's credential binding), not an S3 credential.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";

function sources(dir: URL): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const u = new URL(e.name + (e.isDirectory() ? "/" : ""), dir);
    if (e.isDirectory()) out.push(...sources(u));
    else if (/\.(tsx?|json)$/.test(e.name)) out.push(u.pathname);
  }
  return out;
}

const SIGNING = [/AWS4/i, /hmac/i, /sigv4/i, /x-amz-date/i, /x-amz-content-sha256/i, /x-amz-security-token/i, /accesskey/i, /secretaccesskey/i, /createHmac/, /crypto\.subtle\.sign/, /signature/i];

describe("no credential code in src/", () => {
  const files = sources(new URL("../src/", import.meta.url));

  test("the sweep reads files", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  test("no file contains `kibo.`", () => {
    for (const f of files) expect([f, /kibo\./i.test(readFileSync(f, "utf8"))]).toEqual([f, false]);
  });

  test("no file carries an Authorization header", () => {
    for (const f of files) expect([f, /authorization/i.test(readFileSync(f, "utf8"))]).toEqual([f, false]);
  });

  test("no file holds signing, key or token code", () => {
    for (const f of files) {
      // audit.ts hashes a key name with SHA-256 for the audit event: it is not a signature
      const text = readFileSync(f, "utf8").replace(/SigV4/g, "").replace(/signs?(ed)?\b/gi, "");
      for (const re of SIGNING) expect([f, String(re), re.test(text)]).toEqual([f, String(re), false]);
      for (const w of ["TokenCipher", "getToken", "decrypt(", "importKey", "process.env"]) expect([f, w, text.includes(w)]).toEqual([f, w, false]);
    }
  });

  test("the only network calls are credentials.send: src/ has no fetch and no http client", () => {
    for (const f of files) {
      const text = readFileSync(f, "utf8");
      expect([f, /\bfetch\s*\(/.test(text), /XMLHttpRequest|node:https?|WebSocket/.test(text)]).toEqual([f, false, false]);
    }
    const creds = readFileSync(new URL("../src/credentials.ts", import.meta.url), "utf8");
    expect((creds.match(/\.send\(/g) ?? []).length).toBe(1);
  });

  test("function/ carries no S3 credential: the only Authorization header is the platform reads'", () => {
    const fnFiles = sources(new URL("../function/", import.meta.url));
    expect(fnFiles.length).toBeGreaterThan(1);
    for (const f of fnFiles) {
      const text = readFileSync(f, "utf8");
      expect([f, /kibo\./i.test(text)]).toEqual([f, false]);
      const n = (text.match(/authorization\s*:/gi) ?? []).length;
      expect([f, n]).toEqual([f, f.endsWith("/function/config-reader.ts") ? 1 : 0]);
      for (const re of SIGNING) expect([f, String(re), re.test(text.replace(/SigV4/g, ""))]).toEqual([f, String(re), false]);
    }
    const reader = readFileSync(new URL("../function/config-reader.ts", import.meta.url), "utf8");
    // one network call, and its urls are the platform's own two read routes
    expect((reader.match(/fetchFn\(/g) ?? []).length).toBe(1);
    expect(reader).toContain("/extensions/${encodeURIComponent(client.extensionSlug)}/config`");
    expect(reader).toContain("/extensions/${encodeURIComponent(client.extensionSlug)}/credentials/${encodeURIComponent(role)}/destination`");
    expect((reader.match(/\$\{client\.baseUrl\}/g) ?? []).length).toBe(2);
    expect(/method: "(POST|PUT|PATCH|DELETE)"/.test(reader)).toBe(false);
  });

  test("the sweep catches what it names", () => {
    expect(/authorization/i.test("{ Authorization: `Bearer ${t}` }")).toBe(true);
    expect(SIGNING.some((re) => re.test("AWS4-HMAC-SHA256 Credential=..."))).toBe(true);
  });
});
