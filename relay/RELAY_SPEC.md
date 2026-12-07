# DriveFetch Relay Protocol — v1

A **relay** is a small HTTP endpoint deployed on someone else's network
(Cloudflare Workers, Google Apps Script, Deno, …) that fetches a source URL
*from that network's IP range* on behalf of the DriveFetch engine. The engine
uses relays as alternate "providers": when a source host blocks the main
server's datacenter IP (403/429/TLS reset), the same bytes often come through
fine from a relay's IP range.

The engine probes **all** configured providers (direct + every relay) in
parallel before a job starts, picks the fastest working one, and can switch
providers mid-job if the chosen one starts failing (see
`headSourceMulti` / `pumpOnce` in `../engine/engine.js`).

## Configuration (engine side)

```js
globalThis.__DRIVEFETCH_RELAYS__ = [
  { name: "cf",  base: "https://drivefetch-relay.<you>.workers.dev", key: "<secret>", mode: "raw" },
  { name: "gas", base: "https://script.google.com/macros/s/<id>/exec", key: "<secret>", mode: "gas" },
];
```

On the Node server this is set from the `DRIVEFETCH_RELAYS_JSON` environment
variable (same JSON array). `mode` selects the response dialect:

- `"raw"` — Cloudflare/Deno-style relays (this spec's main protocol).
- `"gas"` — Google Apps Script relays (JSON/base64 dialect, see below).

## Raw mode (`mode: "raw"`)

### Request

```
GET <base>/fetch?u=<urlencoded target URL>&range=<start>-<end>
X-Relay-Key: <key>
```

- `u` — the source URL (required).
- `range` — optional byte range, e.g. `0-0` or `8388608-16777215`.
  Omit for a full-body GET.
- If `<base>` already ends with `/fetch`, the client does not append it again.

### Relay behaviour

- Fetch the target with a **real browser User-Agent** (Chrome/Windows UA,
  `Accept: */*`, `Accept-Language: en-US,en;q=0.9`, `Referer: <target origin>/`)
  — the same headers the engine's direct fetcher sends (`sourceHeaders()`).
- Forward the requested `Range` as `Range: bytes=<start>-<end>`.
- Follow redirects and report the final URL.
- Check `X-Relay-Key` against the relay's configured key; on mismatch return
  HTTP 401 with **no** `X-Source-Status` header.
- The reference Cloudflare implementation buffers the source body in memory
  (DriveFetch chunks are ≤ 32 MB; Workers memory is 128 MB) so it can report
  an exact `X-Content-Length`.

### Response

HTTP 200 whenever the source responded at all (even 403/404). Body = the raw
source body bytes. Headers:

| Header | Meaning |
|---|---|
| `X-Source-Status` | Numeric status the **source** returned (200, 206, 403, …). `0` if the relay could not reach the source at all (then the relay itself answers HTTP 502). |
| `X-Content-Range` | Source `Content-Range`, when present. |
| `X-Content-Length` | Length of the returned body in bytes. |
| `X-Content-Type` | Source `Content-Type`. |
| `X-Final-Url` | Final URL after redirects. |
| `X-Source-Accept-Ranges` | Source `Accept-Ranges`, when present. |
| `X-Content-Disposition` | Source `Content-Disposition`, when present (lets the engine keep the server-provided filename). |

A relay-level failure (bad key, bad params, relay crash) is any response
**without** `X-Source-Status`; the engine treats those as relay errors and
fails over to another provider.

## Apps Script mode (`mode: "gas"`)

Google Apps Script web apps cannot read request headers and cannot return
binary bodies, so the dialect differs in exactly three ways:

1. **Auth:** the key travels as a query parameter `k=<key>` instead of the
   `X-Relay-Key` header.
2. **URL shape:** parameters are appended directly to the Web App `/exec` URL
   (there is no `/fetch` path): `GET <base>?u=…&range=…&format=json&k=…`.
3. **Response:** a JSON envelope (ContentService, `application/json`):

```json
{
  "status": 206,
  "contentRange": "bytes 0-0/1048576",
  "contentLength": 1,
  "contentType": "application/octet-stream",
  "finalUrl": "https://example.com/file.bin",
  "acceptRanges": "bytes",
  "contentDisposition": "",
  "bodyBase64": "AA=="
}
```

Known Apps Script limits: `UrlFetchApp` does not expose the final URL after
redirects, so `finalUrl` echoes the requested URL; UrlFetch response size is
capped (~50 MB) and there are daily URL-fetch quotas — a GAS relay is a
last-resort provider for modest files, not a bulk engine.

## Provider selection & failover (engine side)

- A **provider** is `{type:"direct"}` or `{type:"relay", relay}`.
- `probeProvider(url, provider)` does a 1-byte `Range: bytes=0-0` GET through
  the provider and returns `{ok, status, size, supportsRange, type, filename,
  finalUrl, latencyMs}`.
- `headSourceMulti(url, providers)` probes all providers in parallel, keeps
  the successes, and picks the **lowest latency**. The chosen provider and
  per-provider probe stats are stored on the job (`job.provider`,
  `job.providerStats`).
- During `pumpOnce`, a source fetch that fails with 403/429 or a network
  error triggers one re-probe of the *other* providers; if one works, the job
  switches provider (persisted via the store) and the fetch is retried.
  At most **2 switches per `pumpOnce` call**. Byte ranges make switching safe:
  already-committed bytes are never re-uploaded, and the MD5 state is rebuilt
  from the committed prefix when needed.

## Security notes

- A relay fetches **arbitrary URLs** for whoever holds its key. Keep keys
  secret, use a different key per relay, and rotate on leak. The engine sends
  the key only to the relay itself, never to the source.
- Relays should refuse non-`http(s)` targets. (The main server additionally
  SSRF-guards job URLs before any provider is probed.)
- The Cloudflare implementation reads its key from the `RELAY_KEY` secret
  binding; the Apps Script implementation from Script Properties
  (`RELAY_KEY`), falling back to a placeholder constant you must replace.

## Implementations in this folder

- `cloudflare-worker.js` — paste into the Cloudflare dashboard editor (or
  deploy with wrangler); set the `RELAY_KEY` secret.
- `apps-script.gs` — paste into a Google Apps Script project; set the
  `RELAY_KEY` script property (or replace the placeholder); deploy as a Web
  App (execute as Me, access: Anyone) and use its `/exec` URL as `base`.
