/**
 * The manifest against the signer's own validator, and the pins the design sets.
 *
 * The validator lives in the framework repository; point K9O_MANIFEST_VALIDATOR at its `validate.ts` (the module that exports
 * `validateManifest`) to run the first test. Without it that test is skipped. The framework's validator carries the issuer
 * registry as vendored; a framework that predates `requires[].destination_path_prefixes` refuses the field by name, and this
 * test then fails on that refusal: the field is not removed to make it pass.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { manifest, S3_ROLE } from "../manifest.ts";
import { S3_ROLE as CODE_ROLE } from "../src/destination.ts";

const path = process.env["K9O_MANIFEST_VALIDATOR"];
const GUARDING = ["object_prefix", "max_object_bytes", "outbound_rate_limit_per_minute"] as const;
const text = (f: string): string => readFileSync(new URL(`../${f}`, import.meta.url), "utf8");

describe("manifest validates", () => {
  (path === undefined || path === "" ? test.skip : test)("validateManifest accepts the manifest", async () => {
    const v = (await import(path as string)) as { validateManifest: (m: unknown) => { ok: boolean; error?: unknown; value?: { requires?: unknown; install_config?: unknown } } };
    const r = v.validateManifest(manifest);
    expect(r.error).toBeUndefined();
    expect(r.ok).toBe(true);
    expect(r.value?.requires).toBeDefined();
    const emitted = (r.value?.install_config ?? []) as Array<{ key: string; protected?: boolean }>;
    for (const k of GUARDING) expect([k, emitted.find((c) => c.key === k)?.protected]).toEqual([k, true]);
  });

  test("the install settings are exactly the three, and every one is protected", () => {
    expect((manifest.install_config ?? []).map((c) => c.key).sort()).toEqual([...GUARDING].sort());
    for (const c of manifest.install_config ?? []) expect([c.key, c.protected]).toEqual([c.key, true]);
  });

  test("no setting names the bucket, the region or a host, and none is a closed list that would need labels", () => {
    for (const c of manifest.install_config ?? []) {
      expect(["bucket", "region", "host", "endpoint", "account"].some((w) => c.key.includes(w))).toBe(false);
      expect(c.type === "enum" || c.type === "list").toBe(false);
    }
  });

  test("the install settings avoid the words the validator reserves for destinations and credentials", () => {
    const re = /\b(urls?|uris?|hosts?|hostnames?|domains?|endpoints?|origins?|secrets?|tokens?|passwords?|credentials?|bearer)\b/i;
    for (const c of manifest.install_config ?? []) expect([c.key, re.test(`${c.key} ${c.label} ${c.description}`.replace(/_/g, " "))]).toEqual([c.key, false]);
  });

  test("the declared defaults and bounds are the design's", () => {
    const by = Object.fromEntries((manifest.install_config ?? []).map((c) => [c.key, c]));
    expect(by["put_enabled"]).toBeUndefined();
    expect(by["delete_enabled"]).toBeUndefined();
    expect(by["object_prefix"]).toMatchObject({ type: "string", default: "", max_length: 256 });
    expect(by["max_object_bytes"]).toMatchObject({ type: "integer", default: 524288, min: 1, max: 524288 });
    expect(by["outbound_rate_limit_per_minute"]).toMatchObject({ default: 60, min: 1, max: 100000, sentinels: [-1] });
    // the object_prefix pattern admits what the code admits, and nothing the code refuses by shape
    const re = new RegExp(by["object_prefix"]!.pattern!);
    for (const ok of ["", "a/", "tenant-a/2026/", "a.b_c~d=e@f+g-h/", "x".repeat(255) + "/"]) expect([ok, re.test(ok)]).toEqual([ok, true]);
    for (const bad of [" ", "a b/", "a\\b/", "a\nb/", "a?b/", "a#b/", "a%2Fb/", "x".repeat(256) + "/", "aB3_dE5-gH7iJ9kL1mN3oP5qR7sT9uV1", "a", "tenant-a", "/"]) expect([bad, re.test(bad)]).toEqual([bad, false]);
  });
});

describe("the bucket pin", () => {
  test("one role, shape aws_sigv4, issuer aws-s3, the regional host pattern and the bucket path pattern (the buckets are bound, never named here)", () => {
    expect(manifest.requires).toEqual([
      { role: "aws-s3", shape: "aws_sigv4", credential_source: "install", issuer: "aws-s3", destination_hosts: ["s3.{region}.amazonaws.com"], destination_path_prefixes: ["/{bucket}/"] },
    ]);
    expect(S3_ROLE).toBe(CODE_ROLE);
  });

  test("one egress grant, for that role only, and no other egress or webhook", () => {
    const egress = manifest.permissions.filter((p) => p.domain === "egress");
    expect(egress).toEqual([{ domain: "egress", action: "authenticated_send", qualifier: ["aws-s3"] }]);
    expect(manifest.permissions.some((p) => p.domain === "webhooks")).toBe(false);
    expect((manifest as unknown as { webhookIngress?: unknown }).webhookIngress).toBeUndefined();
  });

  test("the bucket is a request field of every object route; the host, the endpoint and the account are in no request field of the spec", () => {
    const spec = text("openapi.yaml");
    expect(/^\s+(host|endpoint|account|owner_account):/m.test(spec.replace(/owner_account: \{ type: \[string, "null"\][^}]*\}/, ""))).toBe(false);
    expect((spec.match(/name: bucket, in: query/g) ?? []).length).toBe(1);
    expect((spec.match(/bucket: \{ \$ref: "#\/components\/schemas\/BucketName" \}/g) ?? []).length).toBeGreaterThanOrEqual(2);
  });

  test("no personal data is declared and the one table is a counter", () => {
    expect(manifest.schema?.tables).toEqual(["s3_connector_rate_counters"]);
    expect(manifest.personal_data).toEqual([{ table: "s3_connector_rate_counters", no_personal_data: true }]);
  });
});

describe("version pinning", () => {
  test("0.2.0 in the manifest, package.json and openapi.yaml", () => {
    expect(manifest.version).toBe("0.2.0");
    expect(JSON.parse(text("package.json")).version).toBe("0.2.0");
    expect(/^ {2}version: "0.2.0"$/m.test(text("openapi.yaml"))).toBe(true);
  });

  // The CI file is build tooling and is left out of an exported tree; the pins are checked where the file is.
  const ciName = readdirSync(new URL("../", import.meta.url)).find((n) => /^\.[a-z]+-ci\.yml$/.test(n));
  (ciName === undefined ? test.skip : test)("the CI file pins the runtime base and the template", () => {
    const ci = text(ciName!);
    expect(ci).toContain('K9O_RUNTIME_BASE_ID: "sha256:5e4ff4bb697e59a9acf53d79e07da4836c2c1e3e6b715a48e334243033c99691"');
    expect(ci).toContain('BUNDLE_TEMPLATE_SHA: "655ab68a8ff683a58a65de34a077bd248e905320"');
    expect(ci).toContain('TEMPLATE_SHA: "655ab68a8ff683a58a65de34a077bd248e905320"');
    expect(ci).toContain('EXTENSION_SLUG: "s3-connector"');
    expect(ci).toContain('FUNCTION_NAME: "host"');
  });

  test("the function entry and name are the ones the manifest declares", () => {
    const fn = manifest.surfaces.background_logic?.functions?.[0];
    expect([fn?.name, fn?.entry_point]).toEqual(["host", "function/main.ts"]);
    expect(manifest.surfaces.runtime_api).toEqual({ spec: "./openapi.yaml", function: "host" });
    expect(text("function/main.ts")).toContain("startInvokeServer");
  });

  test("the migration creates the one table the manifest names, and its down drops it", () => {
    expect(text("migrations/20261130180000_rate_counters.up.sql")).toContain("CREATE TABLE s3_connector_rate_counters");
    expect(text("migrations/20261130180000_rate_counters.down.sql")).toContain("DROP TABLE IF EXISTS s3_connector_rate_counters");
  });
});
