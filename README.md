# DriveFetch — Save any file straight to Google Drive

DriveFetch saves downloadable files from any website **directly into your own Google Drive, without the file ever passing through your computer or your internet connection**. A public download server fetches the file on the server side and uploads it to your Drive in chunks. Perfect for files that might disappear, files too big for your connection, or connections too unstable to finish a download.

**The server is public and free for everyone.** You do not need your own backend, an API key, or any configuration: install the extension, connect your Google Drive once, and start saving.

## Install & connect (the only setup)

1. Download `DriveFetch-extension-v2.0.0.zip` from the [latest release](https://github.com/rconpilot/DriveFetch/releases/latest) and unzip it.
2. Open `chrome://extensions`, enable **Developer mode**, choose **Load unpacked**, and select the unzipped `extension/` folder.
3. Open the extension settings and click **Connect Google Drive**. Sign in with Google and allow access — the connection completes by itself, nothing to copy or paste.

That is all. The extension already points at the public DriveFetch server.

## Use

- Right-click any download link (or image/video/audio) and choose **“Save to Google Drive (no download)”**, or
- paste a file URL into the extension popup and click **Save to Drive**.

The popup shows your free Drive space and live transfer progress. A transfer is only marked done when the size and MD5 checksum in your Drive match what the server streamed.

## How it works

1. The extension sends only the URL — a few bytes — to the public server.
2. The server checks the file size and your free Drive space **before** downloading anything.
3. It downloads the file in 32 MB chunks (directly, or through a Cloudflare relay when a source blocks the server's IP — providers are probed in parallel, fastest wins, with mid-job failover) and forwards each chunk into a Google Drive **resumable upload session**.
4. After every chunk, and after any failure, the server asks Google itself how many bytes it has committed and resumes exactly from there.
5. While streaming, the server computes an MD5 of the bytes and compares it with the `md5Checksum` Google reports for the finished file.

Each user connects **their own** Google Drive with OAuth. The only scope requested is `drive.file`: DriveFetch can only see and manage files it created itself. Users are fully isolated — nobody can see or touch another user's jobs or files. Disconnecting in the settings revokes the server's access and deletes your data from the server.

Public-server fair-use limits: up to 3 simultaneous transfers per user, 50 transfers per day, files up to 10 GB (and never more than your free Drive space). Private/internal URLs are refused.

## Repository layout

- `extension/` — the Chrome extension (Manifest V3, Persian RTL UI). Settings = connect/disconnect Drive only.
- `server/` — the Node.js backend that runs the public server (no dependencies, Node 18+).
- `engine/` — the transfer engine shared by the server and the tests: resumable-upload state machine, serializable MD5, quota pre-checks, provider probing/failover.
- `relay/` — the Cloudflare Worker relay the engine can use as an alternate fetch provider when a source blocks the main server.
- `worker/` — an alternative Cloudflare Worker backend (self-hosting).
- `test/` — a Node test suite that runs the real engine against a mock source and a mock Drive, including a chaos case where a chunk response is destroyed mid-transfer. Run it with `node test/test.mjs`.

## Self-hosting (optional)

You do not need this to use DriveFetch — the public server is the default. If you want your own backend anyway, see [`server/README.md`](server/README.md). Note the shipped extension is preconfigured for the public server; a self-hosted setup means changing `extension/config.js` to your server URL.

## Honest limits

- Files behind a login, a paywall, or one-time signed URLs may fail: the server does not have your browser cookies.
- Some sites block datacenter IPs or hotlinking; those downloads fail with the server's error shown in the popup.
- Your real ceiling is your Drive storage: the server refuses to start a transfer that does not fit, and tells you by how much.
- The public server is a free community service on a small machine; if it is busy, transfers queue behind the fair-use limits above.

## Privacy

See [PRIVACY.md](PRIVACY.md). Short version: `drive.file` scope only, files pass through the server in chunks and are not kept, no ads or analytics, disconnect deletes your server-side data.

## License

MIT
