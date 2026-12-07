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
