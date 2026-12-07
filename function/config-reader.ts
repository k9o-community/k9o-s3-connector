/**
 * k9o-s3-connector: two read-only reads of the platform, made with the dispatch's plugin token:
 *   - the install's settings, `GET /@<project>/extensions/<slug>/config`;
 *   - the install's credential binding for the S3 role, `GET /@<project>/extensions/<slug>/credentials/<role>/destination`,
 *     which answers the bound hosts, the bound path prefixes, the bound path variables (the bucket list, or `*`), the path
 *     patterns under `*` and the pinned owner account from the binding only.
 *
 * Both are the platform's own routes and the platform's own per-dispatch token. Neither is an S3 credential, and this is the
 * reason this file is outside src/: the sweep over src/ (test/no-token-sweep.test.ts) pins that nothing there carries a
 * credential header at all. The one `Authorization` header and the one network call of this file are in `platformGet`.
 *
 * Both fail closed. Settings: any non-200, malformed or missing value, timeout or `needsReview` is `undefined`. Destination:
 * the platform's answer for a role with no binding is 409 `K9O_CREDENTIAL_ROLE_UNBOUND` (`unbound`); anything else that is
 * not a readable 200 is `unavailable`. The caller refuses in both cases.
 */
import { parseDestination, type DestinationReader, type DestinationState } from "../src/destination.ts";
import { parseSettings, type InstallSettings, type SettingsReader } from "../src/settings.ts";

export type ConfigClient = { baseUrl: string; projectSlug: string; extensionSlug: string; pluginToken: string };
export type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; redirect: "error"; signal: AbortSignal },
) => Promise<{ status: number; json(): Promise<unknown> }>;

const READ_TIMEOUT_MS = 5000;

/** The single read this file makes: a GET with the plugin token. `undefined` when the call fails or answers no JSON. */
async function platformGet(url: string, client: ConfigClient, fetchFn: FetchFn): Promise<{ status: number; body: unknown } | undefined> {
  try {
    const res = await fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${client.pluginToken}`, accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(READ_TIMEOUT_MS),
    });
    let body: unknown = undefined;
    try {
      body = await res.json();
    } catch {
      body = undefined;
    }
    return { status: res.status, body };
  } catch {
    return undefined;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function configSettingsReader(client: ConfigClient, fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn): SettingsReader {
  return {
    async read(): Promise<InstallSettings | undefined> {
      const url = `${client.baseUrl}/@${encodeURIComponent(client.projectSlug)}/extensions/${encodeURIComponent(client.extensionSlug)}/config`;
      const r = await platformGet(url, client, fetchFn);
      if (r === undefined || r.status !== 200 || !isObj(r.body)) return undefined;
      const data = r.body["data"];
      if (!isObj(data) || !isObj(data["values"]) || data["needsReview"] === true) return undefined;
      return parseSettings(data["values"]);
    },
  };
}

export function bindingDestinationReader(client: ConfigClient, role: string, fetchFn: FetchFn = globalThis.fetch as unknown as FetchFn): DestinationReader {
  return {
    async read(): Promise<DestinationState> {
      const url = `${client.baseUrl}/@${encodeURIComponent(client.projectSlug)}/extensions/${encodeURIComponent(client.extensionSlug)}/credentials/${encodeURIComponent(role)}/destination`;
      const r = await platformGet(url, client, fetchFn);
      if (r === undefined || !isObj(r.body)) return { state: "unavailable" };
      if (r.status === 409) {
        const e = r.body["error"];
        const code = isObj(e) ? e["code"] : r.body["code"];
        return code === "K9O_CREDENTIAL_ROLE_UNBOUND" ? { state: "unbound" } : { state: "unavailable" };
      }
      if (r.status !== 200) return { state: "unavailable" };
      return parseDestination(r.body["data"]);
    },
  };
}
