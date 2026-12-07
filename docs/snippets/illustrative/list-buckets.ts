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
