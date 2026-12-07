// DriveFetch relay — Cloudflare Worker implementation (raw mode).
// Spec: RELAY_SPEC.md in this folder.
//
// Deploy: paste this whole file into the Cloudflare dashboard Worker editor
// (or deploy with wrangler), then set the secret:
//   wrangler secret put RELAY_KEY
// (Dashboard: Worker → Settings → Variables → Add → Encrypt.)
// Then configure the engine with:
//   { name: "cf", base: "https://<worker>.<you>.workers.dev", key: "<same key>", mode: "raw" }

const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function sourceHeaders(target, extra) {
  let referer = undefined;
  try {
    referer = new URL(target).origin + "/";
  } catch {}
  return Object.assign(
    {
      "User-Agent": BROWSER_UA,
      Accept: "*/*",
      "Accept-Language": "en-US,en;q=0.9",
    },
    referer ? { Referer: referer } : {},
    extra || {}
  );
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/fetch") {
      return new Response("not found", { status: 404 });
    }
    const expectedKey = env.RELAY_KEY || "";
    if (!expectedKey || request.headers.get("X-Relay-Key") !== expectedKey) {
      // No X-Source-Status on relay-level failures — that is how the
      // engine distinguishes "relay broke" from "source said 403".
      return new Response("unauthorized", { status: 401 });
    }
    const target = url.searchParams.get("u") || "";
    if (!/^https?:\/\//i.test(target)) {
      return new Response("bad target", { status: 400 });
    }
    const range = url.searchParams.get("range") || "";
    const extra = {};
    if (range) extra.Range = "bytes=" + range;

    let res;
    try {
      res = await fetch(target, {
        method: "GET",
        headers: sourceHeaders(target, extra),
        redirect: "follow",
      });
    } catch (e) {
      return new Response(String((e && e.message) || e), {
        status: 502,
        headers: { "X-Source-Status": "0" },
      });
    }

    // Buffer the body so X-Content-Length is exact even when the source
    // used chunked encoding. DriveFetch chunks are <= 32 MB.
    const body = await res.arrayBuffer();
    const headers = {
      "X-Source-Status": String(res.status),
      "X-Content-Length": String(body.byteLength),
      "X-Content-Type": res.headers.get("content-type") || "application/octet-stream",
      "X-Final-Url": res.url || target,
      "Content-Type": "application/octet-stream",
    };
    const cr = res.headers.get("content-range");
    if (cr) headers["X-Content-Range"] = cr;
    const ar = res.headers.get("accept-ranges");
    if (ar) headers["X-Source-Accept-Ranges"] = ar;
    const cd = res.headers.get("content-disposition");
    if (cd) headers["X-Content-Disposition"] = cd;
    return new Response(body, { status: 200, headers });
  },
};
