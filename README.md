# DriveFetch — Save any file straight to Google Drive

DriveFetch saves downloadable files from any website **directly into your own Google Drive, without the file ever passing through your computer or your internet connection**. A small backend fetches the file on the server side and uploads it to your Drive in chunks. Perfect for files you are afraid might disappear, files that are too big for your connection, or connections too unstable to finish a download.

## How it works

1. You click **“Save to Google Drive (no download)”** on any download link (right-click menu), or paste a URL into the extension popup.
2. The extension sends only the URL — a few bytes — to your backend.
3. The backend — a Node server, preconfigured in the public beta since v1.1.0 — checks the file size and your free Drive space **before** downloading anything.
4. It downloads the file in chunks (32 MB on the public backend) and forwards each chunk into a Google Drive **resumable upload session**.
5. After every chunk, and after any failure, the backend asks Google itself how many bytes it has committed and resumes exactly from there — never from its own guess.
6. While streaming, the backend computes an MD5 of the bytes; at the end it compares it with the `md5Checksum` Google reports for the finished file. A transfer is only marked done when size and checksum match.

If a source blocks the main server — a 403, a 429, or a TLS reset from a datacenter IP — the engine probes its other providers in parallel (a Cloudflare Worker relay, see `relay/`) and picks the fastest one that works, switching providers mid-job if the chosen one starts failing. Already-committed bytes are never re-uploaded.

Because chunks are acknowledged one by one and job state (session URI, committed offset, resumable MD5 state) is stored in a database, a crashed worker, a dropped connection, or a closed browser never corrupts or loses a transfer. A free Cron Trigger keeps pumping active jobs every minute even when your browser is closed.

Each user connects **their own** Google Drive with OAuth. The extension only requests the `drive.file` scope: it can only see and manage files it created itself.

## Repository layout

- `extension/` — the Chrome extension (Manifest V3, Persian RTL UI).
- `worker/` — the Cloudflare Worker backend (`worker.js`, `wrangler.toml`, `schema.sql` for D1).
- `engine/` — the transfer engine shared by the worker and the tests: resumable-upload state machine, serializable MD5, quota pre-checks.
- `server/` — the plain Node.js backend (no dependencies, JSON-file storage) that runs the public beta; see `server/README.md` for self-hosting.
- `relay/` — relay implementations (Cloudflare Worker, Google Apps Script) the engine can use as alternate fetch providers when a source blocks the main server.
- `test/` — a Node test-suite that runs the real engine against a mock source server and a mock Drive, including a chaos case where a chunk response is destroyed mid-transfer. Run it with `node test/test.mjs`.

## Setup

### 1. Google OAuth client

1. In [Google Cloud Console](https://console.cloud.google.com/), create a project and enable the **Google Drive API**.
2. Create an **OAuth client ID** of type *Web application*.
3. Add the authorized redirect URI: `https://<your-worker-domain>/auth/callback`.
4. Note the client ID and client secret.

### 2. Backend on Cloudflare (free)

Since v1.1.0 the extension ships with a public backend already configured, so most users can skip this section. To run your own backend instead:

```bash
cd worker
npx wrangler login
npx wrangler d1 create drivefetch
```

Put the returned `database_id` into `wrangler.toml`, then:

```bash
npx wrangler d1 execute drivefetch --remote --file schema.sql
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler deploy
```

Your backend is now live at `https://drivefetch.<your-subdomain>.workers.dev`. It never sleeps and the free plan (100k requests/day) is plenty for personal use.

### 2b. Backend on your own server (Node)

If you have a VPS or any always-on machine, run the plain Node backend instead — it is the same code that powers the public backend, with 32 MB chunks and no per-invocation limits:

```
cd server
GOOGLE_CLIENT_ID=... GOOGLE_CLIENT_SECRET=... PORT=8080 node server.mjs
```

See `server/README.md` for the full setup (OAuth redirect URI, optional relay providers, storage notes). Then point the extension at `https://<your-server>/` in its options page.

### 3. Extension

1. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, select the `extension/` folder.
2. Open the extension options: enter your backend URL and click **Connect Google Drive**.
3. Sign in with Google; the page shows you a personal API key. Paste it into the options page and save.

Done. Right-click any download link — or paste a URL into the popup — and the file lands in your Drive.

## Honest limits

- Files behind a login, a paywall, or one-time signed URLs may fail: the backend does not have your browser cookies.
- Some sites block datacenter IPs or hotlinking; those downloads fail with the server’s error shown in the popup.
- With the public backend, files move in 32 MB chunks; on a self-hosted Workers backend each invocation moves one 8 MB chunk, so very large files simply take more pump cycles (the cron keeps them going automatically).
- Your real ceiling is your Drive storage: the backend refuses to start a transfer that does not fit, and tells you by how much.

## License

MIT
