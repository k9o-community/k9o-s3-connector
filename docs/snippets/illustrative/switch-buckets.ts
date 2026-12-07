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
