/**
 * Every operation in openapi.yaml declares `x-k9o-method: "<group>.<verb>"`: a valid, unique name that is not a reserved word.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const NAME = /^[a-z][A-Za-z0-9]*\.[a-z][A-Za-z0-9]*$/;
const FORBIDDEN = new Set(["then", "constructor", "prototype", "toString", "valueOf", "hasOwnProperty", "__proto__", "toJSON"]);

function operations(): Array<{ route: string; operationId: string; method: string | null }> {
  const text = readFileSync(new URL("../openapi.yaml", import.meta.url), "utf8");
  const out: Array<{ route: string; operationId: string; method: string | null }> = [];
  let path = "";
  let current: { route: string; operationId: string; method: string | null } | null = null;
  let inPaths = false;
  for (const line of text.split("\n")) {
    if (/^\S/.test(line)) inPaths = /^paths:\s*$/.test(line);
    if (!inPaths) continue;
    const p = /^ {2}(\/[^:]*):\s*$/.exec(line);
    if (p) path = p[1]!;
    const m = /^ {4}(get|post|put|patch|delete|head|options):\s*$/.exec(line);
    if (m && path !== "") {
      current = { route: `${m[1]!.toUpperCase()} ${path}`, operationId: "", method: null };
      out.push(current);
      continue;
    }
    if (current === null) continue;
    const id = /^ {6}operationId:\s*(\S+)\s*$/.exec(line);
    if (id) current.operationId = id[1]!;
    const x = /^ {6}x-k9o-method:\s*"([^"]*)"\s*$/.exec(line);
    if (x) current.method = x[1]!;
  }
  return out;
}

describe("x-k9o-method", () => {
  const ops = operations();

  test("the spec has operations", () => {
    expect(ops.length).toBe(7);
  });

  test("every operation declares a name of the form group.verb", () => {
    for (const o of ops) {
      expect([o.route, o.method !== null && NAME.test(o.method)]).toEqual([o.route, true]);
    }
  });

  test("no group or verb is a reserved word", () => {
    for (const o of ops) for (const part of (o.method ?? "").split(".")) expect([o.route, FORBIDDEN.has(part)]).toEqual([o.route, false]);
  });

  test("the names are the documented ones, one per route", () => {
    expect(Object.fromEntries(ops.map((o) => [o.route, o.method]))).toEqual({
      "POST /objects/put": "objects.put",
      "POST /objects/get": "objects.get",
      "POST /objects/head": "objects.head",
      "POST /objects/delete": "objects.delete",
      "GET /objects": "objects.list",
      "GET /buckets": "buckets.list",
      "GET /connection": "connection.status",
    });
  });

  test("no two operations share a name", () => {
    const names = ops.map((o) => o.method);
    expect(new Set(names).size).toBe(names.length);
  });
});
