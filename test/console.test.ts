/**
 * s3-connector Console page tests (no DOM; the page is rendered to static markup):
 *   - the manifest declares exactly the connection page, served by the iframe
 *   - the page shows bound or not, the buckets or `*`, the regions, the account and the last check, and carries no object data
 */

import { describe, expect, test } from "bun:test";
// @ts-expect-error react-dom/server ships no types here (only used by this test)
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";
import { CONSOLE_ROUTES_MAP, ConnectionView, type ConnectionData } from "../src/console.tsx";
import { manifest } from "../manifest.ts";

const BOUND: ConnectionData = {
  bound: true,
  scope: "allow_list",
  buckets: ["acme-prod", "acme-archive"],
  path_patterns: null,
  owner_account: "123456789012",
  regions: ["eu-west-1"],
  checked_at: "2026-11-30T12:00:30.000Z",
  settings: { object_prefix: "tenant-a/", max_object_bytes: 524288, outbound_rate_limit_per_minute: -1 },
};
const html = (d: ConnectionData): string => renderToStaticMarkup(createElement(ConnectionView, { data: d }));

describe("manifest", () => {
  test("one console route, served by the iframe, matching the route map", () => {
    const c = manifest.surfaces?.console as unknown as Record<string, unknown>;
    expect(c["iframe_path"]).toBe("iframe/console/index.html");
    expect([...(manifest.surfaces?.console?.routes ?? [])]).toEqual(Object.keys(CONSOLE_ROUTES_MAP));
    expect(Object.keys(CONSOLE_ROUTES_MAP)).toEqual(["/extensions-admin/s3-connector/connection"]);
  });

  test("storage category", () => {
    expect(manifest.attribution?.function_category).toBe("content-search-storage");
  });
});

describe("connection page", () => {
  test("bound: shows Bound, the buckets, the region, the account, the last check and the settings", () => {
    const h = html(BOUND);
    for (const s of ["Bound", "acme-prod", "acme-archive", "eu-west-1", "123456789012", "Last check", "tenant-a/", "524,288", "no limit"]) expect(h).toContain(s);
    for (const s of ["Writing objects", "Deleting objects", "Turn on", "enabled"]) expect(h).not.toContain(s);
    expect(h).not.toContain("No S3 credential is bound");
  });

  test("`*`: says any bucket of the account and shows the patterns, no list", () => {
    const h = html({ ...BOUND, scope: "wildcard", buckets: null, path_patterns: ["/{bucket}/"] });
    expect(h).toContain("Any bucket of the account");
    expect(h).toContain("/{bucket}/");
    expect(h).not.toContain("acme-prod");
  });

  test("not bound: says so and shows no bucket", () => {
    const h = html({ ...BOUND, bound: false, scope: null, buckets: null, owner_account: null, regions: [] });
    expect(h).toContain("Not bound");
    expect(h).toContain("No S3 credential is bound");
    expect(h).not.toContain("acme-prod");
  });

  test("unreadable settings are said, not guessed", () => {
    expect(html({ ...BOUND, settings: null })).toContain("The install settings could not be read");
  });

  test("the page reads from GET /connection and carries no reference or object listing", () => {
    expect(html(BOUND)).not.toMatch(/client\.storage|createSignedUrl|Storage reference/);
  });
});
