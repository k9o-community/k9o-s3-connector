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
