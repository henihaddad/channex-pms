# Whop API (vendored)

`openapi.json` holds the operations OTAbridge calls (and the schemas they reference), cut from
Whop's published spec at <https://api.whop.com/api/v1/openapi.json> on 2026-12-03. Every Whop call
in `packages/connectivity/src/whop/` cites the operation it was written from in a
`// docs: whop <METHOD> <path>` comment. Refresh by downloading the spec again and keeping the
operations listed under `paths`.
