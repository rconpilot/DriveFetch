# DriveFetch Node backend

The plain Node.js backend (`server.mjs`) — the same code that runs the public DriveFetch server. No build step, no dependencies beyond Node 18+. It is multi-user: anyone can connect their own Google Drive and save files into it; users are isolated from each other.

You do not need to run this to use DriveFetch — the shipped extension already uses the public server. This is for self-hosting.

## Run

```sh
cd server
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... PORT=8080 node server.mjs
```

## Environment

| Variable | Required | What it is |
|---|---|---|
| `GOOGLE_CLIENT_ID` | yes | OAuth client ID (Web application) from Google Cloud Console |
| `GOOGLE_CLIENT_SECRET` | yes | OAuth client secret for the same client |
| `PORT` | no | Listen port, default `8080` |
| `DRIVEFETCH_RELAYS_JSON` | no | JSON array of relay providers, e.g. `[{"name":"cf","base":"https://drivefetch-relay.<you>.workers.dev","key":"...","mode":"raw"}]` — see `../relay/RELAY_SPEC.md` |
| `DRIVEFETCH_MAX_FILE_BYTES` | no | Per-file size cap, default 10 GiB |
| `DRIVEFETCH_MAX_JOBS_PER_DAY` | no | Per-user daily transfer cap, default 50 |

The OAuth client needs the authorized redirect URI `https://<your-domain>/auth/callback` (or `http://localhost:8080/auth/callback` for local testing), and the Google Drive API enabled.

## How it stores data

Users and jobs live in `data.json` next to `server.mjs` (created on first run, written atomically with mode 0600). It holds Google refresh tokens and hashed API keys — **never commit it** (it is gitignored). Active jobs are pumped every 30 seconds in-process, so no cron is needed.

## Endpoints

- `GET /` — public landing page
- `GET /healthz` — health check (version, user count, active jobs)
- `GET /auth/start?pair=<id>` → `GET /auth/callback` — Google OAuth. With a `pair` id (the extension flow) the resulting API key is handed to the extension through `GET /auth/pair/<id>` (single-use, 10-minute expiry), so the user copies nothing. Without it, the callback page shows the personal API key.
- `GET /me` — connected account, Drive quota, limits (Bearer API key)
- `DELETE /me` — disconnect: revokes the Google token and deletes the user and their jobs
- `POST /jobs`, `GET /jobs`, `POST /jobs/:id/pump` — transfers (Bearer API key, own jobs only)

## Abuse guards

- SSRF: job URLs and every redirect hop must resolve to public IPs; private/internal hosts are refused, in the direct fetcher and in the relay.
- Per user: 3 simultaneous transfers, daily transfer cap, per-file size cap, Drive quota pre-check before downloading.
- Global: 12 simultaneous transfers.
