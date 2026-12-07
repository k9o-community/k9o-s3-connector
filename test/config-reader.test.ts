/** The two platform reads (function/config-reader.ts), with a fake fetch: settings and the credential binding. */
import { describe, expect, test } from "bun:test";
import { bindingDestinationReader, configSettingsReader, type ConfigClient, type FetchFn } from "../function/config-reader.ts";
import { parseDestination } from "../src/destination.ts";
import { parseSettings } from "../src/settings.ts";

const client: ConfigClient = { baseUrl: "http://gw.invalid", projectSlug: "my-project", extensionSlug: "s3-connector", pluginToken: "tok" };
const VALUES = { object_prefix: "", max_object_bytes: 524288, outbound_rate_limit_per_minute: 60 };
const DEST = { role: "aws-s3", hosts: ["s3.eu-west-1.amazonaws.com"], pathPrefixes: ["/acme-prod/"], variables: { bucket: ["acme-prod"] }, pathPatterns: null, ownerAccount: "123456789012" };

function fetchOf(status: number, body: unknown, seen: Array<{ url: string; headers: Record<string, string> }> = []): FetchFn {
  return async (url, init) => {
    seen.push({ url, headers: init.headers });
    return { status, json: async () => body };
  };
}

describe("settings read", () => {
  test("reads GET /config with the plugin token and judges the values", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const s = await configSettingsReader(client, fetchOf(200, { data: { values: VALUES, needsReview: false } }, seen)).read();
    expect(s).toEqual({ objectPrefix: "", maxObjectBytes: 524288, outboundRateLimitPerMinute: 60 });
    expect(seen[0]!.url).toBe("http://gw.invalid/@my-project/extensions/s3-connector/config");
    expect(seen[0]!.headers["Authorization"]).toBe("Bearer tok");
  });

  test("a value left over from a removed setting is ignored, not read as a switch", () => {
    const s = parseSettings({ ...VALUES, put_enabled: false, delete_enabled: false });
    expect(s).toEqual({ objectPrefix: "", maxObjectBytes: 524288, outboundRateLimitPerMinute: 60 });
    expect(Object.keys(s ?? {})).not.toContain("putEnabled");
  });

  test("fails closed: non-200, needsReview, a thrown fetch, bad JSON and any bad value are undefined", async () => {
    const bad = [
      configSettingsReader(client, fetchOf(500, { data: { values: VALUES } })),
      configSettingsReader(client, fetchOf(200, { data: { values: VALUES, needsReview: true } })),
      configSettingsReader(client, async () => { throw new Error("down"); }),
      configSettingsReader(client, async () => ({ status: 200, json: async () => { throw new Error("bad json"); } })),
      configSettingsReader(client, fetchOf(200, { data: {} })),
      configSettingsReader(client, fetchOf(200, null)),
    ];
    for (const r of bad) expect(await r.read()).toBeUndefined();
    const v = (o: Record<string, unknown>) => parseSettings({ ...VALUES, ...o });
    for (const o of [{ object_prefix: "/abs" }, { object_prefix: "a/../b" }, { object_prefix: 5 }, { object_prefix: "x".repeat(257) }, { object_prefix: "tenant-a" }, { object_prefix: "a//" }, { object_prefix: "//" }, { max_object_bytes: 0 }, { max_object_bytes: 524289 }, { max_object_bytes: 1.5 }, { outbound_rate_limit_per_minute: 0 }, { outbound_rate_limit_per_minute: 100001 }, { outbound_rate_limit_per_minute: -2 }]) {
      expect([JSON.stringify(o), v(o)]).toEqual([JSON.stringify(o), undefined]);
    }
    expect(v({ object_prefix: "tenant-a/", outbound_rate_limit_per_minute: -1, max_object_bytes: 1 })).toMatchObject({ objectPrefix: "tenant-a/", outboundRateLimitPerMinute: -1, maxObjectBytes: 1 });
  });
});

describe("binding read", () => {
  test("reads the destination route for the aws-s3 role and returns the buckets, the hosts and the owner of the binding", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const d = await bindingDestinationReader(client, "aws-s3", fetchOf(200, { data: DEST, meta: {} }, seen)).read();
    expect(d).toEqual({
      state: "bound",
      destination: {
        hosts: [{ region: "eu-west-1", host: "s3.eu-west-1.amazonaws.com" }],
        scope: { kind: "allow_list", buckets: ["acme-prod"], pathPrefixes: ["/acme-prod/"] },
        ownerAccount: "123456789012",
      },
    });
    expect(seen[0]!.url).toBe("http://gw.invalid/@my-project/extensions/s3-connector/credentials/aws-s3/destination");
  });

  test("an unbound role (409 K9O_CREDENTIAL_ROLE_UNBOUND, in either error shape) is unbound; any other failure is unavailable", async () => {
    expect(await bindingDestinationReader(client, "aws-s3", fetchOf(409, { error: { code: "K9O_CREDENTIAL_ROLE_UNBOUND" } })).read()).toEqual({ state: "unbound" });
    expect(await bindingDestinationReader(client, "aws-s3", fetchOf(409, { code: "K9O_CREDENTIAL_ROLE_UNBOUND" })).read()).toEqual({ state: "unbound" });
    for (const f of [fetchOf(409, { error: { code: "K9O_STATE_CONFLICT" } }), fetchOf(500, {}), fetchOf(403, { error: { code: "K9O_ACCESS_DENIED" } }), fetchOf(200, null), async () => { throw new Error("down"); }]) {
      expect(await bindingDestinationReader(client, "aws-s3", f).read()).toEqual({ state: "unavailable" });
    }
  });

  test("a malformed or unexpected binding is unavailable, so no url is built from it", () => {
    const bad = (o: Record<string, unknown>) => parseDestination({ ...DEST, ...o }).state;
    expect(parseDestination(DEST).state).toBe("bound");
    for (const o of [
      { hosts: [] }, { hosts: ["evil.example.invalid"] },
      { hosts: ["s3.eu-west-1.amazonaws.com.evil.invalid"] }, { hosts: ["s3.EU-west-1.amazonaws.com"] }, { hosts: ["email.eu-west-1.amazonaws.com"] },
      { variables: {} }, { variables: { bucket: "acme-prod" } }, { variables: { bucket: ["Acme"] } }, { variables: { bucket: ["a/b"] } }, { variables: { bucket: ["acme..prod"] } }, { variables: { bucket: ["xn--acme"] } },
      { variables: { bucket: ["192.168.0.1"] } }, { variables: { bucket: ["acme-s3alias"] } }, { variables: { bucket: ["ab"] } },
      { pathPrefixes: [] }, { pathPrefixes: ["/other/"] }, { pathPrefixes: ["/"] }, { variables: null }, { hosts: null },
    ]) {
      expect([JSON.stringify(o), bad(o)]).toEqual([JSON.stringify(o), "unavailable"]);
    }
    // two bound regions are fine now: up to four hosts
    expect(parseDestination({ ...DEST, hosts: ["s3.eu-west-1.amazonaws.com", "s3.us-east-1.amazonaws.com"] }).state).toBe("bound");
    expect(parseDestination(null).state).toBe("unavailable");
    expect(parseDestination([]).state).toBe("unavailable");
  });
});
