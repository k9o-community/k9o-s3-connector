/**
 * k9o-s3-connector: extension-emitted error codes.
 *
 * The `S3_CONNECTOR_*` codes are the extension's own. The platform's `K9O_*` codes (`K9O_STATE_CONFLICT`,
 * `K9O_RATE_LIMITED`, `K9O_ACCESS_DENIED`, `K9O_UPSTREAM_UNAVAILABLE`) are used here with their
 * platform meaning and are not redefined.
 */

export const S3ErrorCode = {
  /** A field of the request is missing or outside its rule. `context.field` names it; never the value. */
  INVALID_REQUEST: "S3_CONNECTOR_INVALID_REQUEST",
  /** The object, or the body it would carry, is over the install's `max_object_bytes` or the platform's send body cap. */
  OBJECT_TOO_LARGE: "S3_CONNECTOR_OBJECT_TOO_LARGE",
  /** The vendor answered 404 to a get. */
  OBJECT_NOT_FOUND: "S3_CONNECTOR_OBJECT_NOT_FOUND",
  /** The vendor answered 401 or 403: the bound credential may not do this. */
  ACCESS_DENIED: "S3_CONNECTOR_ACCESS_DENIED",
  /** The vendor answered 429. */
  RATE_LIMITED: "S3_CONNECTOR_VENDOR_RATE_LIMITED",
} as const satisfies Record<string, `S3_CONNECTOR_${string}`>;

export type S3ErrorCode = (typeof S3ErrorCode)[keyof typeof S3ErrorCode];

/** HTTP status paired with each S3ErrorCode. */
export const S3ErrorHttpStatus: Record<S3ErrorCode, number> = {
  S3_CONNECTOR_INVALID_REQUEST: 400,
  S3_CONNECTOR_OBJECT_TOO_LARGE: 413,
  S3_CONNECTOR_OBJECT_NOT_FOUND: 404,
  S3_CONNECTOR_ACCESS_DENIED: 502,
  S3_CONNECTOR_VENDOR_RATE_LIMITED: 503,
} as const;
