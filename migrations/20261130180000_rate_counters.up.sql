-- k9o-s3-connector: one small counter table, no personal data.
--   s3_connector_rate_counters: S3 calls made in one minute of the install (outbound_rate_limit_per_minute); minute_bucket is whole minutes since the epoch.
CREATE TABLE s3_connector_rate_counters (
  minute_bucket BIGINT PRIMARY KEY,
  count         INTEGER NOT NULL DEFAULT 0
);
