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
