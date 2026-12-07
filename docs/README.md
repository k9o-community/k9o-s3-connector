# S3 connector

The S3 connector lets an operator put, get, check, delete and list objects in the Amazon S3 buckets of the project, through seven routes of the extension. It connects to Amazon S3 with an AWS access key that the installer binds to the install together with the buckets and the regions. Each call names its bucket, and the bucket must be one the installer bound. The platform signs each request; the extension holds no key.

## Contents

1. [Quick start](#1-quick-start)
2. [What it does and does not do](#2-what-it-does-and-does-not-do)
3. [Requirements](#3-requirements)
4. [Install and configure](#4-install-and-configure)
5. [Troubleshooting](#5-troubleshooting)
6. [What it stores and where it sends data](#6-what-it-stores-and-where-it-sends-data)
7. [Limits](#7-limits)
8. [Placeholders](#8-placeholders)
9. [Where to go next](#9-where-to-go-next)

## 1. Quick start

1. Install the S3 connector in the project from the catalogue ([section 4](#4-install-and-configure)).
2. Bind the AWS access key to the install for the role `aws-s3`, with the buckets and the regions ([section 3](#3-requirements)).
3. Call an operation through the extension handle. The bucket is named in each call, so one handle serves every bound bucket: this one lists the first ten objects of one bucket and checks an object in another. The placeholders are in [section 8](#8-placeholders). The listing that follows every page is `snippets/illustrative/list-objects.ts`, the buckets a call may name are `snippets/illustrative/list-buckets.ts` and a put in one bucket with a get from another is `snippets/illustrative/switch-buckets.ts`.

`snippets/illustrative/quick-start.ts`

Illustrative: shows the shape of the call. Replace the placeholders for your project.

```ts
import { createClient } from "@k9o/core";

const k9o = createClient({
  apiKey: process.env.K9O_API_KEY,
  orgSlug: "<org-slug>",
  projectSlug: "<project-slug>",
});

const s3 = k9o.extensions.get("s3-connector");

try {
  // The bucket is named in each call, and must be one the install is bound to. One handle serves them all.
  const page = await s3.objects.list({ query: { bucket: "<bucket>", max_keys: 10 } });
  const archived = await s3.objects.head({ body: { bucket: "<other-bucket>", key: "<object-key>" } });

  // page: { entries: { key, size, last_modified, etag }[], is_truncated, next_token: string | null, skipped }
  for (const entry of page.entries) console.log(entry.key, entry.size);
  console.log(archived.exists); // { exists, size, etag, content_type, last_modified }
} catch (error) {
  // A refused call rejects, for example with S3_CONNECTOR_ACCESS_DENIED.
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/quick-start.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X GET "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects?bucket=<bucket>&max_keys=10" \
  -H "Authorization: Bearer <operator-token>"
```

The response has `entries` (each with `key`, `size`, `last_modified` and `etag`), `is_truncated`, `next_token` and `skipped`. When `next_token` is not `null`, pass it back as `continuation_token` to read the next page. The [usage guide](usage-guide.md) walks through put, get, head, delete and a connection check.

## 2. What it does and does not do

**It does**

- Serve `POST /objects/put`, `POST /objects/get`, `POST /objects/head`, `POST /objects/delete` and `GET /objects` (one page of a listing). Each makes exactly one S3 request.
- Serve `GET /buckets`, the buckets a call may name. For a bound list it answers from the binding with no S3 request; for a binding to any bucket of the account it makes one S3 listing and returns the names only.
- Serve `GET /connection`, which the Console page reads: whether the credential is bound, the buckets, the regions, the account, the time of the check and the install settings. It makes no S3 request.
- Take the bucket from each call and refuse a bucket that the binding does not admit before anything is sent. The binding is one of two forms: a list of 1 to 16 buckets, or `*`, any bucket the key's own account owns, with the path patterns of the extension still bounding every path. The platform checks the bucket again, and names the account the key belongs to on every request, so S3 refuses a bucket that another account owns.
- Send every request to a regional host bound to the install: the only one, or the one a call names in `region` when up to four are bound. The host, the url and the account are never a request field and never a setting.
- Check every key before a request is built: 1 to 1024 bytes of UTF-8, no control character, no leading, doubled or trailing slash, no backslash, no `.` or `..` segment. The key is percent-encoded once.
- Keep a caller inside one folder when **Object prefix** is set.
- Carry an object of at most 524288 bytes (512 KiB), as standard base64 in both directions.
- Answer only the fields listed in the [API reference](api-reference.md): no S3 body, header or error text is passed on.
- Write one audit event per S3 request with the operation, the outcome, the byte count and a hash of the key.

**It does not**

- Hold, show or log the AWS access key, and it signs nothing.
- Copy an object, upload in parts, set an access control list, tag an object, read or delete a version, or make a presigned address. The platform refuses a copy, grant or ACL header and every request that is not a get, head, put or delete of one object, a one-bucket listing, or the listing of bucket names under `*`.
- Switch writing, deleting or any other call on or off. They work as soon as the credential is bound; the limits are the settings in [section 4](#4-install-and-configure), the key's IAM policy and the binding.
- Take any setting from a request body. A body field named like a setting is ignored.
- Retry. A failed S3 request is returned once, whatever its status.
- Serve an S3-compatible service other than Amazon S3, or a region the install is not bound to.
- Store an object, a key name or a listing. Object bytes are in transit only.
- Show or list more than one page per call.

## 3. Requirements

| Need | Detail |
|---|---|
| Client package | `@k9o/core`, which provides `k9o.extensions.get("s3-connector")`. |
| Caller | An operator token with the project role PROJECT_ADMIN, for every route. |
| Credential role | `aws-s3`, shape `aws_sigv4`, issuer `aws-s3`: an AWS access key pair (long-term). A session token is not used. A project admin binds it to the install in the Console. |
| Binding | The buckets, either a list of 1 to 16 bucket names or `*`, and 1 to 4 regional S3 hosts `s3.<region>.amazonaws.com`, entered with the key. The path pattern is `/{bucket}/`. The platform pins the 12-digit account of the key when the credential is bound, through the identity call of the AWS Security Token Service on `sts.<region>.amazonaws.com`, and names it on every request. Widening a binding, by adding a bucket or by moving to `*`, needs an approval. |
| AWS account | General-purpose buckets in the bound regions, owned by the key's account. The access key's IAM user needs `s3:GetObject` (get and head), `s3:PutObject` (put), `s3:DeleteObject` (delete) and `s3:ListBucket` (list) on the buckets, for the routes you use, and `s3:ListAllMyBuckets` for the listing under `*`. |
| Grants | `egress` authenticated send on role `aws-s3`; `audit` write on its own events; `tables` read, write and schema on its own schema. |
| SDK | The function is built with `@k9o/extension-runtime` and `@k9o/extension-manifest` at `^1.7.0`. |

AWS describes the access-key permissions and bucket naming rules at <https://docs.aws.amazon.com/AmazonS3/latest/userguide/>.

## 4. Install and configure

Install the S3 connector in the project from the catalogue. Then a project admin binds the credential for role `aws-s3` (the key pair, the buckets and the regions) and sets the install settings. Until the credential is bound every object route answers `409 K9O_STATE_CONFLICT` with reason `credential_not_bound`. Once it is bound, put, get, head, delete, list and the bucket listing all work: there is no setting that turns one of them on.

| Setting | Type | Default | Range | Effect |
|---|---|---|---|---|
| `object_prefix` (Object prefix) | string | empty (whole bucket) | empty, or a folder path ending in `/`, at most 256 characters | Every key, and every list `prefix`, must start with it. A list with no `prefix` lists under it. A key outside it answers `403 K9O_ACCESS_DENIED` with reason `key_outside_prefix`. |
| `max_object_bytes` (Largest object) | integer | 524288 | 1 to 524288 | A put over it is refused before any request. A get of an object over it is not returned. |
| `outbound_rate_limit_per_minute` (S3 calls per minute) | integer | 60 | 1 to 100000, or -1 for no limit | Requests over the limit are refused with `429 K9O_RATE_LIMITED` and nothing is sent. |

All three settings are protected: a change needs a fresh step-up sign-in. The function reads them on every request with its own plugin token, never from the request body. When they cannot be read it answers `503 settings_unavailable` and sends nothing. There is no fallback to the defaults.

**Object prefix** makes the install a folder of each bucket. It is applied by the extension, to every bucket a call names, on top of the buckets the platform pins; it does not replace an IAM policy on the key.

## 5. Troubleshooting

| You see | Cause | Fix |
|---|---|---|
| `409 K9O_STATE_CONFLICT`, reason `credential_not_bound` | No credential is bound to the install for `aws-s3`. | A project admin binds the access key, the buckets and the regions in the Console. |
| `400 S3_CONNECTOR_INVALID_REQUEST` | A field is missing or outside its rule. `context.field` names it and `context.reason` says why. `bucket` is required in every object call; `region` is required when more than one region is bound (`region_required`). | Fix the field. A key rule is in [section 2](#2-what-it-does-and-does-not-do). |
| `403 K9O_ACCESS_DENIED`, reason `bucket_not_allowed` | The call names a bucket that is not on the list the installer bound. Nothing was sent. | Name a bucket from `GET /buckets`, or ask a project admin to add it to the binding. |
| `403 K9O_ACCESS_DENIED`, reason `region_not_bound` | The call names a region the install is not bound to. | Name one of the regions in `GET /connection`. |
| `403 K9O_ACCESS_DENIED`, reason `path_outside_patterns` | The binding is `*` with a path pattern, and the call reaches a path outside it. | Use a key inside the pattern. |
| `403 K9O_ACCESS_DENIED`, reason `owner_account_unbound` | The binding has no account pinned, as a binding made before the pin has none. | A project admin binds the key again in the Console. |
| `403 K9O_ACCESS_DENIED`, reason `key_outside_prefix` | The key or the list `prefix` does not start with **Object prefix**. | Use a key under the prefix, or change the setting. |
| `403 K9O_ACCESS_DENIED`, reason `operation_refused`, `copy_source_refused` or `destination_refused` | The platform refused the request: it is outside the bound buckets, an administration call, or it carries a copy, grant or ACL header. | The extension never builds such a request; check the binding in the Console. |
| `413 S3_CONNECTOR_OBJECT_TOO_LARGE`, reason `max_object_bytes`, `send_body_cap` or `response_too_large` | The object is over **Largest object**, or over what the platform carries in one call. | Use a smaller object. The ceiling is 524288 bytes. |
| `404 S3_CONNECTOR_OBJECT_NOT_FOUND` | A get found no object under that key. | Check the key. A head answers `exists: false` instead. |
| `502 S3_CONNECTOR_ACCESS_DENIED` | S3 answered 401 or 403: the access key may not do this, or the bucket belongs to another account than the key. | Fix the IAM policy of the access key, or name a bucket of the key's account. |
| `503 S3_CONNECTOR_VENDOR_RATE_LIMITED` | S3 answered 429. | Wait and send again. |
| `502 K9O_UPSTREAM_UNAVAILABLE`, `context.status` | S3 answered another error (a redirect for a bucket in another region, a 5xx), could not be reached, or answered something unreadable. | Name the region the bucket is in, check the regions bound to the install and AWS's status. Nothing is retried. |
| `503 settings_unavailable`, `destination_unavailable` or `rate_counter_unavailable` | The settings, the binding or the call counter could not be read. Nothing was sent. | Send again; if it persists, check the install in the Console. |
| The Console page shows **Not bound** | The role has no credential. | Bind it as above. |

Every code, status and reason is in the [API reference](api-reference.md#6-errors).

## 6. What it stores and where it sends data

| Where | What |
|---|---|
| Table `s3_connector_rate_counters` (schema `k9o_<proj_id>_ext_s3_connector`) | One row per minute in which a request was made: `minute_bucket` (whole minutes since the epoch) and `count`. The previous minute's row is deleted on the next request, when that delete succeeds. No personal data. |
| Audit log | One event `extensions.s3-connector.outbound_call` per S3 request: `operation`, `outcome` (the S3 status number, or `unsent`), `bytes`, `bucket` and, for a request that names one key, `key_hash`. |

The audit log is append-only. `key_hash` is the first 32 hex characters of the SHA-256 of the key. It is not keyed: a key that someone could guess can be confirmed by hashing the guess, so do not put personal data in key names. The audit event holds no key, prefix, content type, url or object bytes. A bucket name is in it: it is bound by the installer, not by the object.

Object bytes, key names and listings are in transit only. They can hold any class of personal data, because the caller decides what it stores; the extension does not inspect, log or store them, and puts none in an error message.

What leaves the platform: one HTTPS request per route call to `s3.<region>.amazonaws.com`, for a region the install is bound to, path `/<bucket>/<key>` for an object, `/<bucket>` with the query `list-type=2`, `prefix`, `continuation-token` and `max-keys` for a listing, or `/` for the listing of bucket names under `*`, sent through the platform's authenticated send. It carries the object bytes and the content type for a put, and nothing else from this extension. The platform adds the signature and the header that names the account the key belongs to. When the credential is bound, the platform makes one more request, to `sts.<region>.amazonaws.com` (the identity call of the AWS Security Token Service, with `<region>` the region of the first bound host), to read the account of the key; it sends no object data. Allow those hosts if your deployment restricts outbound traffic. The extension sends to no other host.

## 7. Limits

| Limit | Value |
|---|---|
| Object size, put and get | at most 524288 bytes (512 KiB), and at most **Largest object** |
| Request body of an operator route | 1 MiB (a 524288-byte object is 699052 characters of base64) |
| Key length | 1 to 1024 bytes of UTF-8 |
| Object prefix | at most 256 characters |
| Buckets in a binding | 1 to 16 names, or `*`; at most 4 path patterns |
| Regions in a binding | 1 to 4 |
| List page | 1 to 1000 entries, 100 by default; 1 page per call |
| Listing answer read | at most 524288 bytes, 8 levels of nesting and 20000 elements |
| S3 requests per route call | 1; no retry |
| S3 calls per minute | 60 by default; 1 to 100000, or no limit with -1 |
| Reads of the settings and of the binding | 2 per route call, each with a 5 s timeout |

The 512 KiB ceiling is the platform's: its send route carries at most `K9O_SEND_BODY_MAX_BYTES` bytes (512 KiB by default and at most) in a request body and in an answer, counted on the decoded bytes. The headers do not count against it, and the base64 form of a 512 KiB object fits in the 1 MiB request body. A deployment that sets a lower send cap refuses a larger object with `413 S3_CONNECTOR_OBJECT_TOO_LARGE`.

## 8. Placeholders

| Placeholder | Meaning |
|---|---|
| `<gateway-url>` | The base URL of the project's gateway. |
| `<project-slug>` | The project's slug. |
| `<org-slug>` | The slug of your organization. |
| `K9O_API_KEY` | The environment variable that holds your project API key. |
| `<operator-token>` | The access token of an operator with the project role PROJECT_ADMIN, from a Console sign-in or a CLI device login. |
| `<object-key>` | The key of an object in a bound bucket, for example `reports/2026/q3.pdf`. |
| `<prefix>` | The start of the keys to list, for example `reports/`. |
| `<region>` | An AWS region the install is bound to, for example `eu-west-1`. |
| `<bucket>` | The name of a bucket the install is bound to. |
| `<other-bucket>` | The name of a second bucket the install is bound to. |

## 9. Where to go next

- [Usage guide](usage-guide.md): connect the account, check the connection, write, read, list, delete, change a setting, rotate the key and remove the extension.
- [API reference](api-reference.md): the function, the routes, the table, the settings, the audit event and every error.
