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
