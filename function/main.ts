/**
 * Packaged sandbox function for k9o-s3-connector (signed function bundle).
 *
 * Serves the routes of src/routes.ts: `POST /objects/put`, `/objects/get`, `/objects/head`, `/objects/delete`, `GET /objects`
 * `GET /buckets` and `GET /connection`. Each object route is one S3 call through `k9o.credentials.send` on the `aws-s3` role. Core
 * signs and adds the credential and the owner header; this function holds none. A call names its bucket, which is checked against
 * the install's credential binding, read per request; the install's settings are read per request as well.
 *
 * The registry client below is built from an inert boot context and does no I/O; the plugin token is minted per dispatch and
 * arrives on the frame, so each handler call builds its own client from `ctx.client`.
 */
import { createExtensionClient, startInvokeServer } from "@k9o/extension-runtime";
import { ROUTES, registerRoutes } from "../src/routes.ts";
import { EXTENSION_SLUG, makeDepsFor } from "./wiring.ts";

const registry = createExtensionClient({
  context: { pluginToken: "boot-inert", baseUrl: "http://127.0.0.1:0", projectId: "boot", projectSlug: "boot" },
});

registerRoutes(
  registry.bff,
  ROUTES,
  makeDepsFor((ctx) => createExtensionClient({ context: { ...ctx.client, extensionSlug: ctx.client.extensionSlug ?? EXTENSION_SLUG } })),
);

startInvokeServer(registry.functions, {
  bff: registry.bff,
  hooks: registry.hooks,
  webhookIngress: registry.webhookIngress,
});
