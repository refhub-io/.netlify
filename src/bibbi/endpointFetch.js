// The transport for a user's custom OpenAI-compatible endpoint (refhub-io/refhub.io#447). Plain
// fetch would resolve the host again after it was checked, so a hostile DNS server could answer
// with a private address the second time (rebinding). This makes the HTTPS request itself with a
// lookup that checks every resolved address and hands the connection exactly those: what was
// checked is what's dialled. TLS still verifies the certificate for the hostname. Redirects are
// never followed, and the body is capped.
import dns from "node:dns";
import https from "node:https";
import { Readable } from "node:stream";
import { isBlockedAddress } from "../safeFetch.js";

/** The most a custom endpoint may send for one request (a whole streamed chat included). */
export const ENDPOINT_MAX_BYTES = 8 * 1024 * 1024;

const notAllowed = () => Object.assign(new Error("The endpoint must resolve to a public address"), { code: "endpoint_not_allowed" });

/**
 * A `lookup` for http(s).request that refuses private and reserved addresses, and returns only the
 * ones it checked.
 * @param {typeof dns.lookup} [lookup]
 */
export function checkedLookup(lookup = dns.lookup) {
  return (/** @type {string} */ hostname, /** @type {any} */ options, /** @type {Function} */ callback) => {
    lookup(hostname, { ...(options ?? {}), all: true, verbatim: true }, (/** @type {any} */ error, /** @type {any} */ addresses) => {
      if (error) return callback(error);
      const list = /** @type {{ address: string; family: number }[]} */ (Array.isArray(addresses) ? addresses : []);
      if (list.length === 0 || list.some((a) => isBlockedAddress(a.address))) return callback(notAllowed());
      if (options?.all) return callback(null, list);
      return callback(null, list[0].address, list[0].family);
    });
  };
}

/**
 * The stream, erroring with { code: "endpoint_too_large" } once it passes maxBytes.
 * @param {ReadableStream<Uint8Array>} body
 * @param {number} maxBytes
 */
export function capBody(body, maxBytes) {
  let seen = 0;
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      seen += chunk.byteLength;
      if (seen > maxBytes) {
        controller.error(Object.assign(new Error("The endpoint sent too much"), { code: "endpoint_too_large" }));
        return;
      }
      controller.enqueue(chunk);
    },
  }));
}

/**
 * fetch-like HTTPS request to a checked, public endpoint: no redirects followed (a 3xx comes back
 * as is), no compression, body capped at ENDPOINT_MAX_BYTES.
 * @param {string} url
 * @param {{ method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal }} [init]
 * @returns {Promise<Response>}
 */
export function endpointFetch(url, init = {}) {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: init.method ?? "GET",
      headers: { ...(init.headers ?? {}), "accept-encoding": "identity", ...(init.body ? { "content-length": String(Buffer.byteLength(init.body)) } : {}) },
      lookup: /** @type {any} */ (checkedLookup()),
      signal: init.signal,
    }, (res) => {
      const status = res.statusCode ?? 502;
      const headers = new Headers();
      for (const [name, value] of Object.entries(res.headers)) {
        if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
      }
      if (status === 204 || status === 304 || (status >= 300 && status < 400)) {
        res.resume();
        resolve(new Response(null, { status, headers }));
        return;
      }
      const body = capBody(/** @type {ReadableStream<Uint8Array>} */ (Readable.toWeb(res)), ENDPOINT_MAX_BYTES);
      resolve(new Response(body, { status, headers }));
    });
    request.on("error", reject);
    if (init.body) request.write(init.body);
    request.end();
  });
}
