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
