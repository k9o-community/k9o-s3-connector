# Illustrative: shows the shape of the call. Replace the placeholders for your project.
curl -X GET "<gateway-url>/@<project-slug>/extensions/s3-connector/api/objects?bucket=<bucket>&max_keys=10" \
  -H "Authorization: Bearer <operator-token>"
