# S3 connector usage guide

The tasks of the S3 connector in the order you do them. For orientation, see the [README](README.md); every field and error is in the [API reference](api-reference.md). The placeholders are in the [README](README.md#8-placeholders).

Each call goes through the extension handle, `k9o.extensions.get("s3-connector")` on the `@k9o/core` client; the [API reference](api-reference.md) maps each route to its handle method. A handle method sends one request to the extension's declared route, with the caller's credential, and the gateway admits operator sessions only.

## Contents

1. [Connect the AWS account and check the connection](#1-connect-the-aws-account-and-check-the-connection)
2. [Name the bucket in each call](#2-name-the-bucket-in-each-call)
3. [Write an object](#3-write-an-object)
4. [Read and check an object](#4-read-and-check-an-object)
5. [List objects](#5-list-objects)
6. [Delete an object](#6-delete-an-object)
7. [Follow an object from request to bucket](#7-follow-an-object-from-request-to-bucket)
8. [Change a setting](#8-change-a-setting)
9. [Rotate the access key](#9-rotate-the-access-key)
10. [Stop and remove the extension](#10-stop-and-remove-the-extension)

## 1. Connect the AWS account and check the connection

**Goal**: bind the buckets to the install and see that the extension reads them.

**Before you start**: you are a project admin. You have an AWS access key pair for an IAM user that can reach the buckets (`s3:ListBucket`, and `s3:GetObject`, `s3:PutObject` or `s3:DeleteObject` for the routes you use), the names of the buckets (1 to 16), or the decision to allow any bucket of the key's account, and the region of each bucket (up to four regions). The buckets are general-purpose buckets.

**Steps**

1. Install the S3 connector in the project from the catalogue.
2. In the Console, open the install and bind the credential for role `aws-s3`: the access key pair, the bucket names (or `*` for any bucket of the key's account) and the regions (the hosts `s3.<region>.amazonaws.com`). The platform holds the key and never shows it again, and reads the account the key belongs to once, at the bind.
3. Open the Console page **S3 connection**, or call `s3.connection.status()`.

`snippets/illustrative/check-connection.ts`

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
  // Read the install's S3 connection: whether the credential is bound, the buckets, the regions and the account.
  const connection = await s3.connection.status();

  console.log(connection.bound, connection.scope, connection.buckets, connection.regions, connection.owner_account);
  // { bound, scope, buckets, path_patterns, owner_account, regions, checked_at, settings }
} catch (error) {
  // A refused call rejects, for example with FORBIDDEN (the operator lacks PROJECT_ADMIN) or destination_unavailable.
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/check-connection.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X GET "<gateway-url>/@<project-slug>/extensions/s3-connector/api/connection" \
  -H "Authorization: Bearer <operator-token>"
```

**Check**: `bound` is `true`, `scope` is `allow_list` with the `buckets` you bound (or `wildcard` with its `path_patterns`), `regions` are the ones you bound, and `owner_account` is the 12-digit account of the key. `settings` shows the three install settings. The check makes no request to S3, so it does not show whether the key's IAM policy allows an operation; a [list](#5-list-objects) does.

**When it goes wrong**

- `bound` is `false`: the credential is not bound. Bind it (step 2).
- `owner_account` is `null`: the binding was made before the account was pinned. Bind the key again. Calls are refused with `owner_account_unbound` until you do.
- `503 destination_unavailable`: the binding could not be read. Send again.
- `settings` is `null`: the install settings could not be read. Object routes refuse until they can.

**Next**: task 2.

## 2. Name the bucket in each call

**Goal**: send each call to the bucket you mean, and switch buckets from one call to the next with one handle.

**Before you start**: task 1 is done. You know the buckets the installer bound, from `s3.connection.status()` or `s3.buckets.list()`.

**Steps**

1. Call `s3.buckets.list()`. For an install bound to a list of buckets it answers that list from the binding, with no request to S3. For an install bound to `*` (any bucket of the key's account) it makes one S3 listing and answers the names only.

`snippets/illustrative/list-buckets.ts`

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
  // Ask which buckets a call may name: the bound list, or the account's buckets when the install is bound to any bucket.
  const result = await s3.buckets.list();

  console.log(result.scope, result.buckets, result.regions); // { scope, buckets, regions, skipped }
} catch (error) {
  // A refused call rejects, for example with K9O_STATE_CONFLICT (credential_not_bound) or S3_CONNECTOR_ACCESS_DENIED.
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/list-buckets.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X GET "<gateway-url>/@<project-slug>/extensions/s3-connector/api/buckets" \
  -H "Authorization: Bearer <operator-token>"
```

2. Put `bucket` in every object call, in the body of a put, get, head or delete and in the query of a list. The call can name a different bucket each time; the extension reads the binding on every call and checks the bucket against it before anything is sent.

`snippets/illustrative/switch-buckets.ts`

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
  // One client, two buckets: each call names its own. A bucket outside the install's binding is refused before anything is sent.
  await s3.objects.put({ body: { bucket: "<bucket>", key: "<object-key>", content_base64: "aGVsbG8=", content_type: "text/plain" } });
  const copy = await s3.objects.get({ body: { bucket: "<other-bucket>", key: "<object-key>" } });

  console.log(copy.size); // { content_base64, content_type, etag, size }
} catch (error) {
  // A refused call rejects, for example with K9O_ACCESS_DENIED (reason bucket_not_allowed or region_not_bound).
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/switch-buckets.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X POST "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects/get" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{ "bucket": "<other-bucket>", "key": "<object-key>" }'
```

3. When the install is bound to more than one region, add `region` (one of the regions in `s3.connection.status()`) to the call. With one bound region it is optional.

**Check**: a call for a bucket on the list answers `200`. A call for any other bucket answers `403 K9O_ACCESS_DENIED` with reason `bucket_not_allowed`, and nothing is sent to S3 or counted against **S3 calls per minute**.

**When it goes wrong**

- `400 S3_CONNECTOR_INVALID_REQUEST` with `context.field` `bucket`: the call has no bucket, or the name is not a general-purpose bucket name.
- `400 S3_CONNECTOR_INVALID_REQUEST` with `context.field` `region` and `context.reason` `region_required`: more than one region is bound; name one.
- `403 K9O_ACCESS_DENIED` with reason `region_not_bound`: the region is not one of the bound hosts.
- `403 K9O_ACCESS_DENIED` with reason `bucket_not_allowed`: the bucket is not on the bound list. A project admin adds it in the Console; adding a bucket is a widening that needs an approval.
- `502 S3_CONNECTOR_ACCESS_DENIED` for a bucket under `*`: S3 refused it, for example because another account owns it. The platform names the key's account on every request, so S3 refuses a bucket of another account even when that bucket's own policy would allow the write.

**Next**: task 3.

## 3. Write an object

**Goal**: store bytes under a key in a bucket.

**Before you start**: task 1 is done. The object is at most 524288 bytes.

**Steps**

1. Choose a key: 1 to 1024 bytes of UTF-8, no leading, doubled or trailing slash, no backslash, no `.` or `..` segment. Use `/` between folder names. If **Object prefix** is set, the key starts with it.
2. Base64-encode the bytes (standard alphabet, with padding) and call `s3.objects.put` with the `bucket`, the `key` and the bytes.

`snippets/illustrative/put-object.ts`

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
  // Write one object. The bytes travel as standard base64.
  const bytes = new TextEncoder().encode("hello");
  const result = await s3.objects.put({
    body: {
      bucket: "<bucket>",
      key: "<object-key>",
      content_base64: Buffer.from(bytes).toString("base64"),
      content_type: "text/plain",
    },
  });

  console.log(result.etag); // { etag }
} catch (error) {
  // A refused call rejects, for example with S3_CONNECTOR_OBJECT_TOO_LARGE or K9O_STATE_CONFLICT (credential_not_bound). Nothing was sent to S3 for a refusal.
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/put-object.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X POST "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects/put" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "bucket": "<bucket>",
    "key": "<object-key>",
    "content_base64": "aGVsbG8=",
    "content_type": "text/plain"
  }'
```

3. Read the answer: `etag`, the entity tag S3 returned, without quotes. It is `null` when S3 returned none the extension accepts.

**Check**: the answer is `200`. A [head](#4-read-and-check-an-object) of the key answers `exists: true`.

**When it goes wrong**

- `400 S3_CONNECTOR_INVALID_REQUEST` with `context.field` `bucket`, `key`, `content_base64` or `content_type`: the field breaks its rule. `content_type` is `type/subtype`, at most 255 characters, and defaults to `application/octet-stream`.
- `413 S3_CONNECTOR_OBJECT_TOO_LARGE`: the object is over the limit. Nothing was sent.
- `502 S3_CONNECTOR_ACCESS_DENIED`: the access key has no `s3:PutObject` on the bucket, or the bucket belongs to another account than the key.

**Next**: task 4.

## 4. Read and check an object

**Goal**: read an object's bytes, or ask whether it exists and how large it is.

**Before you start**: task 1 is done. The object is at most **Largest object** (at most 524288 bytes) for a get.

**Steps**

1. To read the bytes, call `s3.objects.get` with the `bucket` and the key.

`snippets/illustrative/get-object.ts`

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
  // Read one object, and decode its bytes.
  const object = await s3.objects.get({ body: { bucket: "<bucket>", key: "<object-key>" } });

  const bytes = Buffer.from(object.content_base64, "base64");
  console.log(object.content_type, object.etag, object.size, bytes.length); // { content_base64, content_type, etag, size }
} catch (error) {
  // A refused call rejects, for example with S3_CONNECTOR_OBJECT_NOT_FOUND or S3_CONNECTOR_OBJECT_TOO_LARGE.
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/get-object.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X POST "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects/get" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{ "bucket": "<bucket>", "key": "<object-key>" }'
```

2. To check without reading the bytes, call `s3.objects.head` with the same input. It answers `exists`, `size`, `etag`, `content_type` and `last_modified` (an ISO 8601 UTC time). For a key that does not exist it answers `200` with `exists: false` and the other fields `null`.

**Check**: a get answers `size` equal to the number of decoded bytes. A field that S3 sent in a form the extension does not accept (a content type or entity tag that is not well formed, a size that is not a whole number) is `null`.

**When it goes wrong**

- `404 S3_CONNECTOR_OBJECT_NOT_FOUND` on a get: no object under that key.
- `413 S3_CONNECTOR_OBJECT_TOO_LARGE`: the object is over **Largest object** or over what the platform carries in one call. The bytes are not returned. A head still answers its size.
- `502 S3_CONNECTOR_ACCESS_DENIED`: the access key has no `s3:GetObject` on the bucket.

**Next**: task 5.

## 5. List objects

**Goal**: list the keys in a bucket, or under a folder, one page at a time.

**Before you start**: task 1 is done. The access key has `s3:ListBucket` on the bucket.

**Steps**

1. Call `s3.objects.list` with `bucket`, `prefix` (optional), `max_keys` (1 to 1000, default 100) and, for a later page, `continuation_token`, all under `query`. Any other query parameter is ignored.
2. Read `entries`, each with `key`, `size`, `last_modified` and `etag`. When `is_truncated` is `true`, `next_token` is the token of the next page: pass it back as `continuation_token` with the same `prefix`.

`snippets/illustrative/list-objects.ts`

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
  // List every object under a prefix, one page per call, following next_token.
  let continuationToken: string | undefined;
  do {
    const page = await s3.objects.list({ query: { bucket: "<bucket>", prefix: "<prefix>", max_keys: 100, continuation_token: continuationToken } });

    for (const entry of page.entries) console.log(entry.key, entry.size, entry.last_modified, entry.etag);
    continuationToken = page.next_token ?? undefined; // null on the last page
  } while (continuationToken !== undefined);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/list-objects.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X GET "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects?bucket=<bucket>&prefix=<prefix>&max_keys=100" \
  -H "Authorization: Bearer <operator-token>"
```

**Check**: the keys are the ones under your prefix. With **Object prefix** set, a list with no `prefix` lists under it, and a `prefix` that does not start with it answers `403` with reason `key_outside_prefix`.

**When it goes wrong**

- `skipped` is more than 0: some entries have a key that cannot be shown (empty, over 1024 bytes, or holding a control character). They are left out of `entries`.
- A key ending in `/` (a folder marker) is listed, but the object routes refuse it as a key.
- `502 K9O_UPSTREAM_UNAVAILABLE` with `context.reason` `answer_unreadable`: S3 answered a listing the extension does not accept.
- `502 S3_CONNECTOR_ACCESS_DENIED`: the access key has no `s3:ListBucket` on the bucket.

**Next**: task 6.

## 6. Delete an object

**Goal**: remove one object.

**Before you start**: task 1 is done. A delete cannot be undone by this extension: it names no version.

**Steps**

1. Call `s3.objects.delete` with the `bucket` and the key.

`snippets/illustrative/delete-object.ts`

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
  // Delete one object.
  const result = await s3.objects.delete({ body: { bucket: "<bucket>", key: "<object-key>" } });

  console.log(result.ok); // { ok: true }
} catch (error) {
  // A refused call rejects, for example with S3_CONNECTOR_ACCESS_DENIED.
  // Nothing was sent to S3 for a refusal.
  console.error(error instanceof Error ? error.message : error);
}
```

`snippets/illustrative/delete-object.sh`

```bash
# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X POST "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects/delete" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{ "bucket": "<bucket>", "key": "<object-key>" }'
```

**Check**: the answer is `200` with `ok: true`. A head of the key answers `exists: false`. S3 answers the same for a key that did not exist, so `ok: true` does not say the object existed.

**When it goes wrong**

- `502 S3_CONNECTOR_ACCESS_DENIED`: the access key has no `s3:DeleteObject` on the bucket.

**Next**: task 7.

## 7. Follow an object from request to bucket

**Goal**: see what arrives, what is stored and what leaves, for one put.

**Before you start**: tasks 1 and 3 are done.

**Steps**

1. The request reaches the gateway with your operator token. The gateway checks the PROJECT_ADMIN role and passes the request to the extension's function.
2. The function reads the install settings and the credential binding (the buckets, the regions and the account). It checks the key, the content type and the size against the settings, and the bucket and the region against the binding. A refusal here sends nothing.
3. The function counts the call against **S3 calls per minute** in the table `s3_connector_rate_counters`.
4. The function asks the platform to send one `PUT` to `https://s3.<region>.amazonaws.com/<bucket>/<key>`, for the bucket the call named, with the content type and the bytes. The platform checks the bucket against the binding again, signs the request with the access key, adds the header that names the key's account and sends it. The function sets no other header.
5. S3 answers. The function reads the status and the entity tag, and returns `{ etag }`.
6. The function writes one audit event: `put`, the S3 status, the byte count, the bucket and the key hash.

**Check**: the table holds a count for the current minute and no key or bytes. The audit event holds no key. The object is in the bucket under the key you sent.

**When it goes wrong**

- A refusal before step 4 sends nothing and writes no audit event. A refusal before step 3 also leaves the table unchanged.
- `502 K9O_UPSTREAM_UNAVAILABLE` after step 4: the request may or may not have reached S3. Check with a head before you send it again.

**Next**: task 8.

## 8. Change a setting

**Goal**: limit the extension to one folder, change the size limit or the call limit.

**Before you start**: you are a project admin and can complete a step-up sign-in.

**Steps**

1. Open the install settings of the extension in the Console.
2. Change **Object prefix**, **Largest object** or **S3 calls per minute**. The ranges are in the [README](README.md#4-install-and-configure).
3. Save. The next request reads the new value.

**Check**: `s3.connection.status()` shows the new `settings`. A call outside the new prefix or over the new limit is refused.

**When it goes wrong**

- A value outside its range is refused when you save. **Object prefix** is empty or a folder path that ends in `/`.
- Objects already under a different prefix stay in the bucket; the extension only refuses a request outside the new prefix.

**Next**: task 9.

## 9. Rotate the access key

**Goal**: replace the AWS access key without changing the buckets.

**Before you start**: you are a project admin. You have created a new access key for the same IAM user in AWS.

**Steps**

1. In the Console, bind the new key to the install for role `aws-s3`, with the same buckets and regions. The new key must belong to the same AWS account: a key of another account is refused. The platform signs the next request with the new key.
2. In AWS, deactivate and then delete the old key.

**Check**: `s3.connection.status()` still shows the buckets, the regions and the account, and a list answers `200`.

**When it goes wrong**

- `502 S3_CONNECTOR_ACCESS_DENIED` after the swap: the new key's IAM policy lacks an action. Fix it in AWS.

**Next**: task 10.

## 10. Stop and remove the extension

**Goal**: stop all S3 calls and remove what the extension holds.

**Before you start**: you are a project admin.

**Steps**

1. To stop all calls, remove the credential binding for role `aws-s3` in the Console, or disable the extension.
2. To remove the extension, uninstall it. Its schema holds only `s3_connector_rate_counters`.
3. Delete or deactivate the AWS access key in AWS.

**Check**: every object route answers `409 K9O_STATE_CONFLICT` with reason `credential_not_bound`, or the extension no longer answers.

**When it goes wrong**

- Objects stay in the bucket. The extension never owned them; remove them with the AWS tools if you want them gone.
- Audit events already written stay in the project's audit log.

## More operations

| Operation | Route | Platform SDK | curl |
|---|---|---|---|
| `objects.head` | `POST /objects/head` | see above | [curl](snippets/illustrative/objects-head.sh) |
