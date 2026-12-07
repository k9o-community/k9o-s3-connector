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
