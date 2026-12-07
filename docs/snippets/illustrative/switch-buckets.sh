# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X POST "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects/get" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{ "bucket": "<other-bucket>", "key": "<object-key>" }'
