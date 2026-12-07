/**
 * DriveFetch relay — Google Apps Script implementation (gas mode).
 * Spec: RELAY_SPEC.md in this folder.
 *
 * Deploy:
 *   1. Paste this file into a Google Apps Script project.
 *   2. Set the relay key: Project Settings → Script Properties → add
 *      RELAY_KEY = <your secret>  (or replace the placeholder below).
 *   3. Deploy → Web app → Execute as: Me, Access: Anyone.
 *   4. Configure the engine with:
 *      { name: "gas", base: "https://script.google.com/macros/s/<id>/exec",
 *        key: "<same key>", mode: "gas" }
 *
 * Apps Script differences (see spec): web apps cannot read request headers,
 * so the key arrives as the ?k= query parameter, and the body is returned
 * base64-encoded inside a JSON envelope because ContentService is text-only.
 * UrlFetchApp also does not expose the final URL after redirects, so
 * finalUrl echoes the requested URL.
 */

var RELAY_KEY_PLACEHOLDER = "REPLACE_ME";

var BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

function relayKey_() {
  var fromProps = PropertiesService.getScriptProperties().getProperty("RELAY_KEY");
  return fromProps || RELAY_KEY_PLACEHOLDER;
}

function header_(headers, name) {
  var wanted = name.toLowerCase();
  for (var k in headers) {
    if (String(k).toLowerCase() === wanted) return String(headers[k]);
  }
  return "";
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function doGet(e) {
  var params = (e && e.parameter) || {};
  if (!params.k || params.k !== relayKey_()) {
    return jsonOut_({ error: "unauthorized", status: 0 });
  }
  var target = params.u || "";
  if (!/^https?:\/\//i.test(target)) {
    return jsonOut_({ error: "bad target", status: 0 });
  }
  var headers = {
    "User-Agent": BROWSER_UA,
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
  };
  try {
    headers.Referer = target.match(/^https?:\/\/[^/]+/)[0] + "/";
  } catch (err) {}
  if (params.range) headers.Range = "bytes=" + params.range;

  var res;
  try {
    res = UrlFetchApp.fetch(target, {
      method: "get",
      headers: headers,
      muteHttpExceptions: true,
      followRedirects: true,
    });
  } catch (err2) {
    return jsonOut_({
      status: 0,
      contentRange: "",
      contentLength: 0,
      contentType: "",
      finalUrl: target,
      acceptRanges: "",
      contentDisposition: "",
      bodyBase64: "",
      error: String(err2),
    });
  }

  var blob = res.getBlob();
  var bytes = blob.getBytes();
  var respHeaders = res.getHeaders() || {};
  return jsonOut_({
    status: res.getResponseCode(),
    contentRange: header_(respHeaders, "Content-Range"),
    contentLength: bytes.length,
    contentType: header_(respHeaders, "Content-Type") || blob.getContentType() || "",
    finalUrl: target, // UrlFetchApp does not expose the post-redirect URL.
    acceptRanges: header_(respHeaders, "Accept-Ranges"),
    contentDisposition: header_(respHeaders, "Content-Disposition"),
    bodyBase64: Utilities.base64Encode(bytes),
  });
}
