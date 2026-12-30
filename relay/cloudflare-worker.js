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

function isPrivateHost(hostname) {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".lan")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]), b = Number(v4[2]);
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && (b === 168 || b === 0)) return true;
    if (a === 198 && (b === 18 || b === 51)) return true;
    if (a === 203 && b === 0) return true;
    if (a >= 224) return true;
    return false;
  }
  if (host.includes(":")) {
    if (host === "::1" || host === "::") return true;
    if (/^fe[89ab]/.test(host) || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("ff")) return true;
    if (host.startsWith("::ffff:")) return isPrivateHost(host.slice(7));
  }
  return false;
}

async function guardedFetch(target, extra) {
  let current = target;
  for (let hop = 0; hop <= 5; hop++) {
    const u = new URL(current);
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new Error("bad protocol");
    if (isPrivateHost(u.hostname)) throw new Error("private host blocked");
    const res = await fetch(current, {
      method: "GET",
      headers: sourceHeaders(current, extra),
      redirect: "manual",
    });
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get("location");
      if (!loc) return res;
      current = new URL(loc, current).toString();
      continue;
    }
    return res;
  }
  throw new Error("too many redirects");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname !== "/fetch") {
      return new Response("not found", { status: 404 });
    }
    const expectedKey = env.RELAY_KEY || "";
    if (!expectedKey || request.headers.get("X-Relay-Key") !== expectedKey) {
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
      res = await guardedFetch(target, extra);
    } catch (e) {
      return new Response(String((e && e.message) || e), {
        status: 502,
        headers: { "X-Source-Status": "0" },
      });
    }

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
