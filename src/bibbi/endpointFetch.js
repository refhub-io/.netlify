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

const badResponse = (/** @type {string} */ message) => Object.assign(new Error(message), { code: "endpoint_bad_response" });
const NO_BODY = new Set([204, 205, 304]);

/**
 * The endpoint's answer as a web Response, or a throw with { code: "endpoint_bad_response" }:
 * nothing the endpoint sends can make this throw anything else. A status outside 200-599 or a
 * header the platform can't carry is refused; a redirect or a no-body status drops the connection
 * (destroy, not drain, so the byte cap can't be skipped); anything else streams, capped.
 * @param {import('node:http').IncomingMessage} res
 * @returns {Response}
 */
export function responseFrom(res) {
  try {
    const status = res.statusCode;
    if (typeof status !== "number" || status < 200 || status > 599) throw badResponse(`The endpoint answered with status ${status}`);
    const headers = new Headers();
    for (const [name, value] of Object.entries(res.headers ?? {})) {
      if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : String(value));
    }
    if (NO_BODY.has(status) || (status >= 300 && status < 400)) {
      res.destroy();
      return new Response(null, { status, headers });
    }
    return new Response(capBody(/** @type {ReadableStream<Uint8Array>} */ (Readable.toWeb(res)), ENDPOINT_MAX_BYTES), { status, headers });
  } catch (caught) {
    res.destroy();
    if (/** @type {{ code?: string }} */ (caught)?.code === "endpoint_bad_response") throw caught;
    throw badResponse("The endpoint's answer couldn't be read");
  }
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
      res.on("error", () => { /* surfaced through the body stream, or ignored once destroyed */ });
      try {
        resolve(responseFrom(res));
      } catch (caught) {
        reject(caught);
      }
    });
    request.on("error", reject);
    if (init.body) request.write(init.body);
    request.end();
  });
}
