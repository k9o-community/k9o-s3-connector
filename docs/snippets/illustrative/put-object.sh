# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X POST "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects/put" \
  -H "Authorization: Bearer <operator-token>" \
  -H "Content-Type: application/json" \
  -d '{
    "bucket": "<bucket>",
    "key": "<object-key>",
    "content_base64": "aGVsbG8=",
    "content_type": "text/plain"
  }'
