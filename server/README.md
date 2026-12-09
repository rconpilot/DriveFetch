# DriveFetch Node backend

The plain Node.js backend (`server.mjs`) — the same code that runs the public beta backend since v1.1.0. No build step, no dependencies beyond Node 18+.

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
| `DRIVEFETCH_RELAYS_JSON` | no | JSON array of relay providers, e.g. `[{"name":"cf","base":"https://drivefetch.<you>.workers.dev","key":"...","mode":"raw"}]` — see `../relay/RELAY_SPEC.md` |

The OAuth client needs the authorized redirect URI `https://<your-domain>/auth/callback` (or `http://localhost:8080/auth/callback` for local testing).

## How it stores data

Users and jobs live in `data.json` next to `server.mjs` (created on first run). It holds Google refresh tokens and hashed API keys — **never commit it** (it is gitignored). Active jobs are pumped every 30 seconds in-process, so no cron is needed.

## Endpoints

- `GET /` — health check
- `GET /auth/start` → `GET /auth/callback` — Google OAuth; shows a personal API key at the end
- `GET /me`, `POST /jobs`, `GET /jobs`, `POST /jobs/:id/pump` — extension API (Bearer API key)

Point the extension at your server URL in its options page, then click **Connect Google Drive**.
