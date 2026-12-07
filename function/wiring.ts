/**
 * k9o-s3-connector: the production dependencies of the routes (src/routes.ts).
 *
 * Calls to S3 go through `k9o.credentials.send` on the `aws-s3` role: core signs and adds the credential. The install's
 * settings and its credential binding (the buckets, the regions and the owner account) are read per request from the platform with the dispatch's
 * plugin token (function/config-reader.ts); when either cannot be read the route refuses. A request body never supplies one.
 */
import type { DispatchContext, ExtensionClient } from "@k9o/extension-runtime";
import { emitOutboundCall } from "../src/audit.ts";
import { senderFor, type CredentialsClient } from "../src/credentials.ts";
import { S3_ROLE, type DestinationReader } from "../src/destination.ts";
import type { DepsFor, RateTables } from "../src/routes.ts";
import type { SettingsReader } from "../src/settings.ts";
import { bindingDestinationReader, configSettingsReader, type ConfigClient, type FetchFn } from "./config-reader.ts";

export const EXTENSION_SLUG = "s3-connector";

const clientOf = (extensionSlug: string, ctx: DispatchContext): ConfigClient => ({
  baseUrl: ctx.client.baseUrl ?? "",
  projectSlug: ctx.client.projectSlug ?? "",
  extensionSlug: ctx.client.extensionSlug ?? extensionSlug,
  pluginToken: ctx.client.pluginToken ?? "",
});

export const defaultSettingsFor = (extensionSlug: string, fetchFn?: FetchFn) => (ctx: DispatchContext): SettingsReader =>
  configSettingsReader(clientOf(extensionSlug, ctx), fetchFn);

export const defaultDestinationFor = (extensionSlug: string, fetchFn?: FetchFn) => (ctx: DispatchContext): DestinationReader =>
  bindingDestinationReader(clientOf(extensionSlug, ctx), S3_ROLE, fetchFn);

export function makeDepsFor(clientFor: (ctx: DispatchContext) => ExtensionClient, extensionSlug: string = EXTENSION_SLUG): DepsFor {
  const settingsFor = defaultSettingsFor(extensionSlug);
  const destinationFor = defaultDestinationFor(extensionSlug);
  return (ctx) => {
    const client = clientFor(ctx);
    return {
      send: senderFor((client as unknown as { credentials: CredentialsClient }).credentials, S3_ROLE),
      tables: client.tables as unknown as RateTables,
      settings: settingsFor(ctx),
      destination: destinationFor(ctx),
      audit: (e) => emitOutboundCall(client.audit, e),
    };
  };
}
