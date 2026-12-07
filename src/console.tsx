/**
 * s3-connector: Console UI, served as an iframe from the extension's static bundle (`iframe/console/index.html`).
 *
 * One page, "Connection": whether the install's S3 credential is bound, the buckets (or `*`), the regions and the account it is
 * bound to, when this was checked, and the install settings that limit what the routes do. The state comes from `GET /connection` on this extension's
 * API, which reads the credential binding and the install settings and makes no S3 call. Binding the credential, and changing a
 * setting, belong to the Console; this page changes nothing.
 *
 * The look is the Console's (src/ui: tokens, Notice, Panel, Stat, PageHeader). Calls go through the Console (`host.api`), which
 * makes them as the operator; the iframe holds no token.
 */

import { useCallback, useEffect, useState, type FC } from "react";
import type { Host } from "./ui/host.ts";
import { Button, Loading, Notice, PageHeader, Panel, Pill, Stat } from "./ui/kit.tsx";

export type ConnectionData = {
  bound: boolean;
  /** `allow_list` (the bound buckets) or `wildcard` (any bucket of the key's account); null when not bound. */
  scope: "allow_list" | "wildcard" | null;
  buckets: string[] | null;
  path_patterns: string[] | null;
  owner_account: string | null;
  regions: string[];
  checked_at: string;
  settings: {
    object_prefix: string;
    max_object_bytes: number;
    outbound_rate_limit_per_minute: number;
  } | null;
};

type State = { status: "loading" } | { status: "loaded"; data: ConnectionData } | { status: "error"; message: string };

const errorText = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const num = (n: number): string => n.toLocaleString();

export function _fmtTime(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? new Date(ms).toLocaleString() : "unknown";
}

/** The page body for one answer. Pure, so it renders without a host. */
export const ConnectionView: FC<{ data: ConnectionData; refreshing?: boolean; onRefresh?: () => void }> = ({ data, refreshing, onRefresh }) => (
  <main className="k9o-page">
    <PageHeader
      title="S3 connection"
      sub="Read from the install's credential binding. Nothing on this page is read from your bucket."
      actions={onRefresh ? <Button variant="secondary" loading={refreshing === true} onClick={onRefresh}>Check again</Button> : undefined}
    />

    {!data.bound && (
      <Notice variant="warning" title="No S3 credential is bound">
        Every object call is refused until a project admin binds the AWS access key for the <code>aws-s3</code> role, with the
        buckets and the regions, on the install page in the Console.
      </Notice>
    )}

    <div className="k9o-stats">
      <Stat text label="Credential" value={data.bound ? <Pill variant="success">Bound</Pill> : <Pill variant="warning">Not bound</Pill>} />
      <Stat text label="Buckets" value={data.scope === "wildcard" ? <Pill variant="warning">Any bucket of the account</Pill> : data.buckets !== null ? `${data.buckets.length} bound` : "—"} />
      <Stat text label={data.regions.length === 1 ? "Region" : "Regions"} value={data.regions.length > 0 ? <code>{data.regions.join(", ")}</code> : "—"} />
      <Stat text label="Account" value={data.owner_account !== null ? <code>{data.owner_account}</code> : "—"} />
      <Stat text label="Last check" value={_fmtTime(data.checked_at)} />
    </div>

    {data.bound && data.scope === "allow_list" && data.buckets !== null && (
      <Panel title="Buckets a call may name" description="Each call names one of these. Any other bucket is refused before anything is sent.">
        <table className="k9o-table">
          <tbody>
            {data.buckets.map((b) => <tr key={b}><td className="k9o-primary"><code>{b}</code></td></tr>)}
          </tbody>
        </table>
      </Panel>
    )}
    {data.bound && data.scope === "wildcard" && (
      <Panel title="Any bucket of the account" description="A call may name any bucket that the key's own account owns. The platform names the account on every request, and these patterns still bound every path.">
        <table className="k9o-table">
          <tbody>
            {(data.path_patterns ?? []).map((p) => <tr key={p}><td className="k9o-primary"><code>{p}</code></td></tr>)}
          </tbody>
        </table>
      </Panel>
    )}

    <Panel title="Install settings" description="Read on every call. A project admin changes them in the Console.">
      {data.settings === null ? (
        <Notice variant="warning" title="The install settings could not be read">
          Object calls are refused while they cannot be read.
        </Notice>
      ) : (
        <table className="k9o-table">
          <tbody>
            <tr><td className="k9o-primary">Object prefix</td><td>{data.settings.object_prefix === "" ? <span className="k9o-meta">none (whole bucket)</span> : <code>{data.settings.object_prefix}</code>}</td></tr>
            <tr><td className="k9o-primary">Largest object</td><td>{num(data.settings.max_object_bytes)} bytes</td></tr>
            <tr><td className="k9o-primary">S3 calls per minute</td><td>{data.settings.outbound_rate_limit_per_minute === -1 ? "no limit" : num(data.settings.outbound_rate_limit_per_minute)}</td></tr>
          </tbody>
        </table>
      )}
    </Panel>
  </main>
);

const Connection: FC<{ host: Host }> = ({ host }) => {
  const [state, setState] = useState<State>({ status: "loading" });
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    setRefreshing(true);
    try {
      const r = await host.api<ConnectionData>("GET", "/connection");
      setState({ status: "loaded", data: r.data });
    } catch (e) {
      setState({ status: "error", message: errorText(e) });
    } finally {
      setRefreshing(false);
    }
  }, [host]);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.status === "loading") {
    return (
      <main className="k9o-page">
        <PageHeader title="S3 connection" />
        <Loading>Reading the connection…</Loading>
      </main>
    );
  }
  if (state.status === "error") {
    return (
      <main className="k9o-page">
        <PageHeader title="S3 connection" actions={<Button variant="secondary" loading={refreshing} onClick={load}>Check again</Button>} />
        <Notice variant="danger" title="Couldn't read the connection">{state.message}</Notice>
      </main>
    );
  }
  return <ConnectionView data={state.data} refreshing={refreshing} onRefresh={load} />;
};

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Keys match manifest.surfaces.console.routes. */
export const CONSOLE_ROUTES_MAP: Record<string, FC<{ host: Host }>> = {
  "/extensions-admin/s3-connector/connection": Connection,
};

/** The page: this extension serves one view, whatever route the Console sends. */
export const ConsoleApp: FC<{ host: Host }> = ({ host }) => <Connection host={host} />;

export { Connection };
