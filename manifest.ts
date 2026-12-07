/**
 * k9o-s3-connector: an external-bucket connector for Amazon S3.
 *
 * Gives operators five object calls and a bucket listing on the buckets the installer binds: put, get, head, delete and list
 * of objects, and the buckets a call may name. Each call is one S3 request through the platform's credential egress on the
 * `aws-s3` role. The AWS access key is entered for the install in the Console and held by the platform, which signs each
 * request (SigV4) and names the account the key belongs to on every request; this extension holds no key and signs nothing.
 *
 * The buckets and the regions are not settings. The installer binds them with the credential: either an allow-list of up to 16
 * buckets (the value of the `{bucket}` path variable) or `*`, any bucket the key's own account owns, with the path pattern
 * below still bounding every path; and up to 4 regional hosts `s3.{region}.amazonaws.com`. The caller names the bucket in each
 * call (and the region when more than one is bound). The function reads the binding on every call, refuses a bucket it does not
 * admit, and the platform refuses it again.
 *
 * Writing, deleting and every other call are on once the credential is bound; there is no switch for any of them.
 * Not offered: copy, multipart upload, ACLs, tagging, versions, presigned urls, and any S3-compatible service other than Amazon S3.
 *
 * Surfaces:
 *   - runtime API: `POST /objects/put`, `/objects/get`, `/objects/head`, `/objects/delete`, `GET /objects`, `GET /buckets`,
 *     `GET /connection` (operators with PROJECT_ADMIN), served by the sandbox function `host`;
 *   - Console UI: the connection page (bound or not, the buckets, regions and account, last check), framed as an iframe
 *     (`bun run build:iframe`).
 *
 * Schema (k9o_<proj_id>_ext_s3_connector): `s3_connector_rate_counters`, the calls made in a minute, for `outbound_rate_limit_per_minute`.
 * Error codes: S3_CONNECTOR_* for the extension's own, K9O_* where the platform's meaning applies.
 * The slug is `s3-connector`; the `k9o-` prefix is the repository name only.
 */

import type { Manifest } from "@k9o/extension-manifest";
import { MANIFEST_VERSION_V2_LAUNCH } from "@k9o/extension-manifest";

type S3Manifest = Omit<Manifest, "requires"> & {
  readonly requires: ReadonlyArray<{
    readonly role: string;
    readonly shape: "aws_sigv4";
    readonly credential_source: "install";
    readonly issuer: "aws-s3";
    readonly destination_hosts: readonly string[];
    /** The path pattern: `{bucket}` is a whole-segment variable the installer binds with the credential, as a list of buckets or `*`. */
    readonly destination_path_prefixes: readonly string[];
  }>;
};

export const S3_ROLE = "aws-s3";

export const manifest: S3Manifest = {
  manifest_version: MANIFEST_VERSION_V2_LAUNCH,
  slug: "s3-connector",
  name: "S3 connector",
  version: "0.2.0",
  publisher: {
    name: "Kilimanjaro",
    url: "https://kilimanjaro.dev",
  },
  description:
    "Puts, gets, heads, deletes and lists objects in the Amazon S3 buckets that you bind with an AWS access key, for operators with the project role PROJECT_ADMIN. Each call names its bucket; each is one S3 request signed by the platform, which the extension never holds.",

  // The AWS access key pair, bound to the install in the Console together with the buckets (a list, or `*`) and the regions.
  // Core holds the key, signs each request and names the key's account on it; the extension names the request url and sets no
  // credential or owner header. The platform refuses a request outside the bound buckets, an administration call, and a copy,
  // grant or ACL header.
  requires: [
    {
      role: S3_ROLE,
      shape: "aws_sigv4",
      credential_source: "install",
      issuer: "aws-s3",
      destination_hosts: ["s3.{region}.amazonaws.com"],
      destination_path_prefixes: ["/{bucket}/"],
    },
  ],

  // Read per call from this install's own settings (`GET /config`); a setting that cannot be read refuses the call.
  install_config: [
    {
      key: "object_prefix",
      label: "Object prefix",
      description: "When set, every object name this extension reads, writes, deletes or lists must start with this text, on top of the buckets the platform pins. It is a folder path that ends with a slash, such as reports/2026/, at most 256 characters. Empty means the whole bucket.",
      type: "string",
      default: "",
      max_length: 256,
      pattern: "^(?:|[A-Za-z0-9._~=@+/-]{1,255}/)$",
      protected: true,
    },
    {
      key: "max_object_bytes",
      label: "Largest object",
      description: "The most bytes one object may have for a put or a get. An object over this is refused. The platform carries at most 524288 bytes (512 KiB) in one call, so this cannot be raised above that.",
      type: "integer",
      default: 524288,
      min: 1,
      max: 524288,
      protected: true,
    },
    {
      key: "outbound_rate_limit_per_minute",
      label: "S3 calls per minute",
      description: "The most S3 calls this install makes in one minute. Calls over the limit are refused without being sent. -1 turns the limit off.",
      type: "integer",
      default: 60,
      min: 1,
      max: 100000,
      sentinels: [-1],
      protected: true,
    },
  ],

  permissions: [
    // The outbound calls: core signs, adds the credential and checks the destination.
    { domain: "egress", action: "authenticated_send", qualifier: [S3_ROLE] },
    // One event per call: operation, outcome, byte count, the bucket and a key hash.
    { domain: "audit", action: "write", qualifier: "_self" },
    { domain: "tables", action: "read", qualifier: "_self" },
    { domain: "tables", action: "write", qualifier: "_self" },
    { domain: "tables", action: "schema", qualifier: "_self" },
  ],
  external_endpoints: [
    {
      method: "POST",
      path: "/objects/put",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Write one object to a bound bucket from a bucket name, a key, its bytes as base64 and an optional content type (at most 512 KiB). One S3 call.",
    },
    {
      method: "POST",
      path: "/objects/get",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Read one object from a bound bucket by bucket name and key: its bytes as base64, content type, entity tag and size (at most 512 KiB). One S3 call.",
    },
    {
      method: "POST",
      path: "/objects/head",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Check one object in a bound bucket by bucket name and key: whether it exists, and its size, entity tag, content type and last modified time. One S3 call.",
    },
    {
      method: "POST",
      path: "/objects/delete",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Delete one object from a bound bucket by bucket name and key. One S3 call.",
    },
    {
      method: "GET",
      path: "/objects",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "List one page of object names (at most 1000) in a bound bucket with size, last modified time and entity tag, and a token for the next page. One S3 call.",
    },
    {
      method: "GET",
      path: "/buckets",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "The buckets a call may name: the bound allow-list (no S3 call), or under `*` the names of the key's account (one S3 call).",
    },
    {
      method: "GET",
      path: "/connection",
      auth: "operator-jwt",
      min_role: "PROJECT_ADMIN",
      description: "Console connection page: whether the credential is bound, the buckets (or `*`), the regions and the account it is bound to, and the install settings. Makes no S3 call.",
    },
  ],
  surfaces: {
    console: {
      routes: ["/extensions-admin/s3-connector/connection"],
      // `bundle` stays because the SDK's ConsoleSurface type requires it (as in k9o-stripe); nothing builds it.
      bundle: "./dist/console.js",
      iframe_path: "iframe/console/index.html",
    },
    // `function` names the sandbox function that serves the routes.
    runtime_api: { spec: "./openapi.yaml", function: "host" },
    background_logic: {
      runtime_tier: "wasm",
      functions: [
        {
          name: "host",
          runtime: "bun",
          tier: "sandbox",
          entry_point: "function/main.ts",
          description: "Serves the object routes and the connection route; stateless, writes s3_connector_rate_counters.",
        },
      ],
    },
  },
  schema: {
    tables: ["s3_connector_rate_counters"],
    migrations: "./migrations/",
  },
  // Personal data, one entry per table. The counter holds a minute number and a count; object names and bytes are never stored.
  personal_data: [{ table: "s3_connector_rate_counters", no_personal_data: true }],
  attribution: {
    built_by: "kilimanjaro",
    function_category: "content-search-storage",
  },
  listing: {
    tagline: "Put, get, list and delete objects in your Amazon S3 buckets.",
    long_description:
      "**S3 connector.** Gives operators with the project role PROJECT_ADMIN five calls on Amazon S3 buckets: put, get, head, delete and list. Each call names its bucket, and the bucket must be one the installer bound with the AWS access key: a list of up to 16 buckets, or any bucket the key's own account owns. Each call is one S3 request that the platform signs with that key; this extension never holds the key. The regions are bound with the key and cannot be changed by a request. Writing and deleting work as soon as the key is bound, an object is at most 512 KiB, and **Object prefix** can limit the calls to one folder. Copy, multipart upload, access control lists and presigned addresses are not offered.",
    categories_secondary: ["storage", "s3"],
    keywords: ["s3", "storage", "objects", "bucket", "aws"],
  } as Manifest["listing"] & {
    readonly appIconUrl?: string;
    readonly bannerUrl?: string;
    readonly previewUrls?: readonly string[];
  },
};
