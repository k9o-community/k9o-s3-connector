# S3 connector API reference

Every function, route, table, setting, event and error of the S3 connector. For orientation, see the [README](README.md).

The base URL of the routes is `<gateway-url>/@<project-slug>/extensions/s3-connector/api`. The placeholders are in the [README](README.md#8-placeholders). Every operation needs a caller with the project role PROJECT_ADMIN. Errors have the form `{ "error": { "code", "message", "context" } }`, and a handle call that is refused rejects with such an error; `context` is present when the entry says so and never holds a key, an object or a vendor message.

Each operation is called through the extension handle, `k9o.extensions.get("s3-connector")` on the `@k9o/core` client. Each operation id has the form `group_verb`, with the verb last, and the handle method is `k9o.extensions.get("s3-connector").<group>.<verb>(input)`. The input object holds the query parameters under `query` and the body fields under `body`, and no other key, and the result holds the fields of its `200` answer.

| Operation id | Route | Handle method |
|---|---|---|
| `objects_put` | `POST /objects/put` | `s3.objects.put(input)` |
| `objects_get` | `POST /objects/get` | `s3.objects.get(input)` |
| `objects_head` | `POST /objects/head` | `s3.objects.head(input)` |
| `objects_delete` | `POST /objects/delete` | `s3.objects.delete(input)` |
| `objects_list` | `GET /objects` | `s3.objects.list(input)` |
| `buckets_list` | `GET /buckets` | `s3.buckets.list(input)` |
| `connection_status` | `GET /connection` | `s3.connection.status()` |

## Contents

1. [Functions](#1-functions)
2. [Routes](#2-routes)
3. [Tables](#3-tables)
4. [Settings](#4-settings)
5. [Events the extension writes](#5-events-the-extension-writes)
6. [Errors](#6-errors)

## 1. Functions

### `host`

One sandbox function (Bun runtime, `function/main.ts`) that serves every route below. It holds no state between calls and builds its clients from each dispatch.

| | |
|---|---|
| Called by | the gateway, for operator calls |
| Needs | the project role PROJECT_ADMIN; it acts in the project that owns the install |
| Idempotent | per route; see section 2 |
| Limits | an operator request body is at most 1 MiB |

**Input**: the HTTP request of the route. **Output**: the answer of the route. **Errors**: section 6.

On every request that can reach S3, in this order: the install settings are read; the request is checked; the credential binding is read; the bucket, the region, the owner account and the path are checked against the binding; the per-minute call is counted; one S3 request is sent; one audit event is written. A refusal at any step ends the request there. Put and delete are on whenever the credential is bound: no setting switches them.

## 2. Routes

The bucket rules, for every route that takes a `bucket`: the name is a general-purpose bucket name (3 to 63 characters of lowercase letters, digits, `.` and `-`, no `..`, `.-` or `-.`, not shaped like an IP address, none of the reserved prefixes and suffixes), and it is one the binding admits. When the install is bound to a list, the name must be on the list, otherwise the call is refused with `K9O_ACCESS_DENIED`, reason `bucket_not_allowed`. When it is bound to `*`, any name that passes the rule is sent, inside the path patterns of the binding, and S3 refuses a bucket that the key's account does not own. A call names its `region` when the install is bound to more than one regional host; with one it is optional. The bucket is read from the call, never from a setting.

The key rules, for every route that takes a `key`: 1 to 1024 bytes of UTF-8; no control character (U+0000 to U+001F, U+007F to U+009F, U+2028, U+2029); no lone surrogate; no leading `/`; no `\`; no empty segment (so no `//` and no trailing `/`); no `.` or `..` segment; and it starts with the **Object prefix** setting. A key is percent-encoded once, byte by byte, with only `A-Z a-z 0-9 - . _ ~` and the `/` between segments left as they are. A `%` in a key is data and is sent as `%25`.

### `POST /objects/put`

Handle method: `objects.put`

Writes one object with one S3 `PutObject`.

| | |
|---|---|
| Called by | an operator |
| Needs | PROJECT_ADMIN |
| Idempotent | yes: the same key and bytes leave the same object, and a put over an existing key replaces it |
| Limits | at most 524288 bytes and at most **Largest object**; request body at most 1 MiB; **S3 calls per minute** |

**Input**

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `bucket` | string | yes | | The bucket rules above. |
| `region` | string | no | the one bound region | One of the bound regions, such as `eu-west-1`. Required when more than one is bound. |
| `key` | string | yes | | The key rules above. |
| `content_base64` | string | yes | | The bytes as standard base64 with padding. The empty string is an empty object. |
| `content_type` | string | no | `application/octet-stream` | `type/subtype`, optionally with `; name=value` parameters, at most 255 characters. Sent as the only header. |

Any other field is ignored.

**Output**

| Field | Type | Notes |
|---|---|---|
| `etag` | string or null | The entity tag S3 returned, without quotes; `null` when it is absent or not well formed. |

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| `S3_CONNECTOR_INVALID_REQUEST` | 400 | A field breaks its rule. | Fix `context.field`. |
| `K9O_ACCESS_DENIED` | 403 | Reason `key_outside_prefix`, or a platform refusal (section 6). | See section 6. |
| `S3_CONNECTOR_OBJECT_TOO_LARGE` | 413 | Over **Largest object** or the platform's one-call limit. | Send fewer bytes. |
| others | | Section 6. | |

**Example**: SDK `snippets/illustrative/put-object.ts`; curl `snippets/illustrative/put-object.sh`

### `POST /objects/get`

Handle method: `objects.get`

Reads one object with one S3 `GetObject`.

| | |
|---|---|
| Called by | an operator |
| Needs | PROJECT_ADMIN |
| Idempotent | yes (read only) |
| Limits | the object at most 524288 bytes and at most **Largest object**; **S3 calls per minute** |

**Input**

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `bucket` | string | yes | | The bucket rules above. |
| `region` | string | no | the one bound region | As for `/objects/put`. |
| `key` | string | yes | | The key rules above. |

**Output**

| Field | Type | Notes |
|---|---|---|
| `content_base64` | string | The bytes as standard base64. |
| `content_type` | string or null | S3's content type, or `null` when it is not `type/subtype` with well-formed parameters. |
| `etag` | string or null | Without quotes. |
| `size` | integer | The number of bytes returned. |

**Errors**

| Code | Status | When | What to do |
|---|---|---|---|
| `S3_CONNECTOR_OBJECT_NOT_FOUND` | 404 | S3 answered 404. | Check the key. |
| `S3_CONNECTOR_OBJECT_TOO_LARGE` | 413 | The object is over **Largest object** (`context.reason` `max_object_bytes`) or the platform's answer limit (`response_too_large`). Nothing is returned. | Use `/objects/head` for its size. |
| others | | Section 6. | |

**Example**: SDK `snippets/illustrative/get-object.ts`; curl `snippets/illustrative/get-object.sh`

### `POST /objects/head`

Handle method: `objects.head`

Checks one object with one S3 `HeadObject`.

| | |
|---|---|
| Called by | an operator |
| Needs | PROJECT_ADMIN |
| Idempotent | yes (read only) |
| Limits | **S3 calls per minute** |

**Input**: `bucket`, `region` and `key`, as for `/objects/get`.

**Output**

| Field | Type | Notes |
|---|---|---|
| `exists` | boolean | `false` when S3 answered 404; then every other field is `null`. |
| `size` | integer or null | From S3's `content-length`, a whole number of at most 15 digits; otherwise `null`. |
| `etag` | string or null | Without quotes. |
| `content_type` | string or null | As for `/objects/get`. |
| `last_modified` | ISO 8601 timestamp or null | S3's HTTP date as an ISO 8601 UTC time; `null` when it is not an HTTP date. |

**Errors**: section 6.

### `POST /objects/delete`

Handle method: `objects.delete`

Deletes one object with one S3 `DeleteObject`. It never names a version.

| | |
|---|---|
| Called by | an operator |
| Needs | PROJECT_ADMIN |
| Idempotent | yes: S3 answers the same for a key that does not exist |
| Limits | **S3 calls per minute** |

**Input**: `bucket`, `region` and `key`, as for `/objects/get`.

**Output**

| Field | Type | Notes |
|---|---|---|
| `ok` | boolean | `true`. |

**Errors**: section 6.

**Example**: SDK `snippets/illustrative/delete-object.ts`; curl `snippets/illustrative/delete-object.sh`

### `GET /objects`

Handle method: `objects.list`

Lists one page of the named bucket with one S3 `ListObjectsV2`.

| | |
|---|---|
| Called by | an operator |
| Needs | PROJECT_ADMIN |
| Idempotent | yes (read only) |
| Limits | 1 to 1000 entries a page; the listing answer at most 524288 bytes; **S3 calls per minute** |

**Input** (query string)

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `bucket` | string | yes | | The bucket rules above. |
| `region` | string | no | the one bound region | As for `/objects/put`. |
| `prefix` | string | no | **Object prefix**, else none | The key rules above, except that it may be empty or end in `/`. Must start with **Object prefix**. |
| `continuation_token` | string | no | none | The `next_token` of the page before: printable ASCII with no space, at most 1024 characters. |
| `max_keys` | integer | no | 100 | 1 to 1000. |

Any other query parameter is ignored. The request to S3 carries `list-type=2`, `prefix`, `continuation-token` and `max-keys` and no other parameter.

**Output**

| Field | Type | Notes |
|---|---|---|
| `entries` | array of object | At most 1000. Each has `key` (string), `size` (integer or null), `last_modified` (ISO 8601 timestamp or null) and `etag` (string or null, without quotes). |
| `is_truncated` | boolean | `true` when S3 says more entries follow. |
| `next_token` | string or null | The token of the next page when `is_truncated` is `true` and S3 sent a well-formed one; otherwise `null`. |
| `skipped` | integer | Entries left out because their key is empty, over 1024 bytes or holds a control character. |

**Errors**: `K9O_UPSTREAM_UNAVAILABLE` (502) with `context.reason` `answer_unreadable` when S3's listing is not an accepted document, and section 6. The listing reader refuses a document type declaration, an entity declaration, a processing instruction, a CDATA section, a comment, any entity other than `&amp; &lt; &gt; &quot; &apos;` and numeric references to characters XML allows, more than 8 levels, more than 20000 elements and any text over 8192 characters in one element.

**Example**: SDK `snippets/illustrative/list-objects.ts`; curl `snippets/illustrative/list-objects.sh`

### `GET /buckets`

Handle method: `buckets.list`

Answers which buckets a call may name. Under a bound list it answers from the binding: no S3 request, nothing counted against **S3 calls per minute**, no audit event. Under `*` it makes one S3 listing of the key's account (path `/`, no query), and the platform returns the bucket names only.

| | |
|---|---|
| Called by | an operator |
| Needs | PROJECT_ADMIN |
| Idempotent | yes (read only) |
| Limits | **S3 calls per minute**, under `*` only |

**Input** (query string)

| Field | Type | Required | Default | Notes |
|---|---|---|---|---|
| `region` | string | no | the one bound region | Under `*` only: the bound region the listing is sent to. Required when more than one is bound. |

**Output**

| Field | Type | Notes |
|---|---|---|
| `scope` | string | `allow_list` or `wildcard`. |
| `buckets` | array of string | The bound list, or under `*` the account's bucket names that pass the bucket rule. |
| `regions` | array of string | The bound regions, 1 to 4. |
| `skipped` | integer | Under `*`: names left out because they fail the bucket rule. Always 0 under a list. |

**Errors**: `K9O_UPSTREAM_UNAVAILABLE` (502) when the listing is not the platform's answer of names, `S3_CONNECTOR_ACCESS_DENIED` (502) when S3 refused it (the key lacks `s3:ListAllMyBuckets`), and section 6.

**Example**: SDK `snippets/illustrative/list-buckets.ts`; curl `snippets/illustrative/list-buckets.sh`. A put and a get on two buckets with one handle: `snippets/illustrative/switch-buckets.ts`, `snippets/illustrative/switch-buckets.sh`.

### `GET /connection`

Handle method: `connection.status`

Reads the credential binding and the install settings for the Console page. It makes no S3 request and does not count against **S3 calls per minute**.

| | |
|---|---|
| Called by | the Console page, as an operator |
| Needs | PROJECT_ADMIN |
| Idempotent | yes (read only) |
| Limits | none |

**Output**

| Field | Type | Notes |
|---|---|---|
| `bound` | boolean | `false` when the role has no credential bound. |
| `scope` | string or null | `allow_list` or `wildcard`; `null` when not bound. |
| `buckets` | array of string or null | The bound list, 1 to 16 names; `null` under `*` and when not bound. |
| `path_patterns` | array of string or null | Under `*`: the path patterns that still bound every request, with the bucket filled in; otherwise `null`. |
| `owner_account` | string or null | The 12-digit account the platform pinned for the key; `null` when none is pinned or the role is not bound. |
| `regions` | array of string | The labels of the bound hosts `s3.<region>.amazonaws.com`, 1 to 4; empty when not bound. |
| `checked_at` | ISO 8601 timestamp | When the function read the binding. |
| `settings` | object or null | `object_prefix`, `max_object_bytes`, `outbound_rate_limit_per_minute`; `null` when the settings cannot be read. |

**Errors**: `503 destination_unavailable` when the binding cannot be read or does not describe the buckets, the regional S3 hosts and the owner account in the form the platform answers.

**Example**: SDK `snippets/illustrative/check-connection.ts`; curl `snippets/illustrative/check-connection.sh`

## 3. Tables

### `s3_connector_rate_counters`

Schema `k9o_<proj_id>_ext_s3_connector`. Counts S3 requests in a minute for **S3 calls per minute**. No personal data.

| Column | Type | Null | Default | Meaning |
|---|---|---|---|---|
| `minute_bucket` | bigint | no | | Whole minutes since the epoch. Primary key. |
| `count` | integer | no | 0 | Requests counted in that minute. |

Read and written by the function only. A request reads the row of the current minute and writes it back one higher; it deletes the row of the minute before when it can. The row of the minute before is deleted when that delete succeeds. A read returns at most 1 row.

## 4. Settings

Read on every request, never from a request body. A project admin changes them in the Console, and a change needs a fresh step-up. A change takes effect on the next request. Each setting is protected.

| Setting | Type | Default | Range | Effect |
|---|---|---|---|---|
| `object_prefix` | string | `""` | empty, or a folder path ending in `/`, at most 256 characters, matching `^(?:\|[A-Za-z0-9._~=@+/-]{1,255}/)$` | Every key and list `prefix` must start with it. The key rules also apply to it. |
| `max_object_bytes` | integer | 524288 | 1 to 524288 | Largest object for a put or a get. |
| `outbound_rate_limit_per_minute` | integer | 60 | 1 to 100000, or -1 | S3 requests a minute; -1 is no limit. |

The buckets and the regions are not settings. They are bound with the credential, and there is no setting that switches put, delete or any other call on or off.

## 5. Events the extension writes

### `extensions.s3-connector.outbound_call`

One event after each S3 request, or after a request the platform refused to send. It is written by the extension and shown as the extension's own statement. The write is best effort: a failure never changes the answer. A request refused before a send writes none.

| Field | Type | Notes |
|---|---|---|
| `operation` | string | `put`, `get`, `head`, `delete`, `list` or `buckets` (the listing under `*`). |
| `outcome` | string | The S3 status number, or `unsent` when the platform refused or could not send. |
| `bytes` | integer | The object bytes sent plus those returned (a list counts the bytes of S3's answer). |
| `bucket` | string | The bucket the call named; absent for `buckets`. |
| `key_hash` | string | The first 32 hex characters of the SHA-256 of the key; absent for `list` and `buckets`. |

## 6. Errors

Codes beginning `S3_CONNECTOR_` are the extension's. `K9O_*` codes are the platform's, used with their platform meaning. A refusal that says "nothing was sent" made no S3 request. No error is retried by the extension.

| Code | Status | `context` | When | Retry can succeed |
|---|---|---|---|---|
| `OPERATOR_REQUIRED` | 401 | | No signed-in operator. | after signing in |
| `FORBIDDEN` | 403 | | The operator lacks PROJECT_ADMIN. | no |
| `METHOD_NOT_ALLOWED` | 405 | | The method is not served on the path. | no |
| `REQUEST_TOO_LARGE` | 413 | | The request body is over 1 MiB. | no |
| `S3_CONNECTOR_INVALID_REQUEST` | 400 | `field`, `reason` | A field breaks its rule. `reason` is a fixed word: `not_an_object`, `not_a_string`, `empty`, `too_long`, `bad_encoding`, `control_character`, `leading_slash`, `backslash`, `empty_segment`, `dot_segment`, `not_base64`, `bad_content_type`, `bad_prefix`, `bad_token`, `bad_max_keys`, `bad_bucket`, `bad_region` or `region_required`. | no |
| `K9O_ACCESS_DENIED` | 403 | `reason` | `bucket_not_allowed`: the bucket is not on the bound list. `region_not_bound`: the region is not one of the bound hosts. `path_outside_patterns`: under `*`, the path is outside the binding's patterns. `key_outside_prefix`: the key or prefix is outside **Object prefix**. `operation_refused`: the platform refused the request as not a get, head, put or delete of one object, a one-bucket listing or the listing of bucket names under `*`. `owner_account_unbound`: the binding has no account pinned for the key (a binding made before the pin); bind the key again. `copy_source_refused`: the platform refused a copy, grant or ACL header. `destination_refused`: the platform refused the destination. Nothing was sent. | no |
| `K9O_STATE_CONFLICT` | 409 | `reason` `credential_not_bound` | No S3 credential is bound to the install. Nothing was sent. | after it is bound |
| `S3_CONNECTOR_OBJECT_TOO_LARGE` | 413 | `reason` | `max_object_bytes`: over **Largest object**. `send_body_cap`: over the platform's request limit. `response_too_large`: over the platform's answer limit. | no |
| `S3_CONNECTOR_OBJECT_NOT_FOUND` | 404 | | A get found no object. | after the object exists |
| `K9O_RATE_LIMITED` | 429 | `reason` `platform_send_limit` when it is the platform's | This install's per-minute limit, or the platform's send limit, is reached. Nothing was sent. | next minute |
| `S3_CONNECTOR_ACCESS_DENIED` | 502 | | S3 answered 401 or 403. | after the IAM policy is fixed |
| `S3_CONNECTOR_VENDOR_RATE_LIMITED` | 503 | | S3 answered 429. | yes |
| `K9O_UPSTREAM_UNAVAILABLE` | 502 | `status`, or `reason` `answer_unreadable` | S3 could not be reached, answered another non-2xx status (`context.status`), or answered something unreadable. | maybe |
| `settings_unavailable` | 503 | | The install settings could not be read. Nothing was sent. | yes |
| `destination_unavailable` | 503 | | The binding could not be read, or does not describe the buckets, hosts and account in the platform's form. Nothing was sent. | yes |
| `rate_counter_unavailable` | 503 | | The call counter could not be read or written. Nothing was sent. | yes |
| `INTERNAL_ERROR` | 500 | | The request could not be completed. Nothing of what failed is returned. | maybe |
