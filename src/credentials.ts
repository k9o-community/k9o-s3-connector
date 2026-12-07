/**
 * k9o-s3-connector: how a request reaches the vendor. One `k9o.credentials.send` on the `aws-s3` role.
 *
 * Core signs the request with the bound credential (SigV4) and sends it to the destination the install's binding pins;
 * this extension builds no credential header, signs nothing and holds no secret. A body travels as bytes (the runtime
 * carries it as base64 on the wire, both ways).
 */

export type SendRequest = { method: string; url: string; headers?: Record<string, string>; body?: Uint8Array };
export type SendResult = { status: number; headers: Record<string, string>; body: Uint8Array };

/** The runtime's `k9o.credentials` namespace, as far as this extension uses it. */
export type CredentialsClient = { send(role: string, request: SendRequest): Promise<SendResult> };

/** One send, on one role. A thrown error is the platform's own and reaches the caller as thrown. */
export type Sender = (request: SendRequest) => Promise<SendResult>;

export function senderFor(credentials: CredentialsClient, role: string): Sender {
  return (request) => credentials.send(role, request);
}
