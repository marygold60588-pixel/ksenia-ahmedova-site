# ksenia-site-leads-relay

Cloudflare Worker that delivers owner Telegram alerts for site leads.

## Auth for deploy (required)

Wrangler is not logged in on this machine. Provide one of:

1. `CLOUDFLARE_API_TOKEN` (Account → API Tokens) with:
   - Account → Workers Scripts: Edit
   - Account → Workers KV Storage: Edit
   - Account → Account Settings: Read
2. Or run `npx wrangler login` and complete OAuth in the browser.

Then:

```bash
cd workers/ksenia-site-leads-relay
npx wrangler@4 deployments list
npx wrangler@4 versions download   # if available — backup live script
npm test
npx wrangler@4 deploy
```

## Contract (compatible with backend `leads-async-queue-1`)

**Request** `POST /` JSON:

```json
{ "text": "...", "leadId": "uuid-optional" }
```

Header: `Authorization: Bearer <RELAY_SECRET>`

**Success** (delivery confirmed by Telegram `ok:true`):

```json
{ "ok": true, "message_id": 123, "deduped": false }
```

**Auth / hard failure**:

```json
{ "ok": false, "reason": "unauthorized" }
```

HTTP status: 2xx only when `ok === true`. Never treat bare HTTP 200 without `ok:true` as success on the backend.

## Dedup

Workers KV namespace `LEAD_DEDUP` keyed by `leadId`. Parallel requests use a short `inflight` marker; uncertain Telegram outcomes do not write a permanent delivered marker.
