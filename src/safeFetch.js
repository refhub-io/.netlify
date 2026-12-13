// @ts-check
// Server-side fetches of URLs a client supplies (PDF sources), kept to the public internet (#12).
// Every hop is checked: the URL and each redirect it leads to, by the addresses its hostname
// resolves to, against private, loopback, link-local and other reserved ranges, IPv4 and IPv6. A
// redirect to another origin drops the forwarded cookie, and a body is read only up to a limit.
//
// Residual risk: DNS can answer differently between the check and the connection (rebinding). Pinning
// the checked address in the HTTP agent would close that; the response is only ever used if it's a
// PDF, which limits what such a request could reveal.
import dns from "node:dns/promises";
import net from "node:net";

const BLOCKED = new net.BlockList();
for (const [address, prefix] of /** @type {[string, number][]} */ ([
  ["0.0.0.0", 8], // "this" network
  ["10.0.0.0", 8], // private
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8], // loopback
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12], // private
  ["192.0.0.0", 24], // IETF protocol assignments
  ["192.0.2.0", 24], // documentation
  ["192.168.0.0", 16], // private
  ["198.18.0.0", 15], // benchmarking
  ["198.51.100.0", 24], // documentation
  ["203.0.113.0", 24], // documentation
  ["224.0.0.0", 3], // multicast, reserved, broadcast
])) BLOCKED.addSubnet(address, prefix, "ipv4");
for (const [address, prefix] of /** @type {[string, number][]} */ ([
  ["::", 128], // unspecified
  ["::1", 128], // loopback
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
  ["2001:db8::", 32], // documentation
  ["100::", 64], // discard
])) BLOCKED.addSubnet(address, prefix, "ipv6");

/** The IPv4 address an IPv6 one carries (IPv4-mapped ::ffff:a.b.c.d, or NAT64 64:ff9b::/96), if any. */
/**
 * @param {string} ipv6
 * @returns {string | null}
 */
function embeddedIpv4(ipv6) {
  const lower = ipv6.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  if (mapped) return mapped[1];
  const hexMapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower) ?? /^64:ff9b::([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (hexMapped) {
    const [hi, lo] = [parseInt(hexMapped[1], 16), parseInt(hexMapped[2], 16)];
    return `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;
  }
  const nat64 = /^64:ff9b::(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
  return nat64 ? nat64[1] : null;
}

/** Whether an IP address is outside the public internet. */
/** @param {string} address */
export function isBlockedAddress(address) {
  const type = net.isIP(address);
  if (type === 4) return BLOCKED.check(address, "ipv4");
  if (type === 6) {
    const v4 = embeddedIpv4(address);
    if (v4) return BLOCKED.check(v4, "ipv4");
    return BLOCKED.check(address, "ipv6");
  }
  return true; // not an address at all
}

/** @param {string} message */
function blocked(message) {
  const error = /** @type {import('./types.js').CodedError} */ (new Error(message));
  error.code = "ssrf_blocked";
  return error;
}

/**
 * Throws unless `url` is http(s) and every address its host resolves to is public. Returns the
 * parsed URL. `lookup` is injectable for tests.
 */
/**
 * @typedef {(host: string, options: { all: true; verbatim: boolean }) => Promise<{ address: string }[]>} Lookup
 */
/**
 * @param {string} url
 * @param {{ lookup?: Lookup }} [options]
 * @returns {Promise<URL>}
 */
export async function assertPublicUrl(url, { lookup = dns.lookup } = {}) {
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    const error = /** @type {import('./types.js').CodedError} */ (new Error("Invalid source URL."));
    error.code = "invalid_source_url";
    throw error;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    const error = /** @type {import('./types.js').CodedError} */ (new Error("Source URL must use http or https."));
    error.code = "invalid_source_url";
    throw error;
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost")) {
    throw blocked("Source URL must not point to internal infrastructure.");
  }
  /** @type {string[]} */
  let addresses;
  if (net.isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
    } catch {
      const error = /** @type {import('./types.js').CodedError} */ (new Error("Source URL's host could not be resolved."));
      error.code = "invalid_source_url";
      throw error;
    }
  }
  if (addresses.length === 0 || addresses.some(isBlockedAddress)) {
    throw blocked("Source URL must not point to internal infrastructure.");
  }
  return parsed;
}

const MAX_REDIRECTS = 5;

/**
 * fetch, but checking every hop with assertPublicUrl and following redirects itself (up to 5). A
 * redirect to another origin drops the Cookie header. The response carries `finalUrl`.
 */
/**
 * @param {string} url
 * @param {Omit<RequestInit, 'headers'> & { headers?: Record<string, string> }} [init]
 * @param {{ lookup?: Lookup; fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<Response & { finalUrl: string }>}
 */
export async function safeFetch(url, init = {}, { lookup, fetchImpl = fetch } = {}) {
  let current = url;
  /** @type {Record<string, string>} */
  let headers = { ...(init.headers ?? {}) };
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    const checked = await assertPublicUrl(current, { lookup });
    const response = await fetchImpl(checked.toString(), { ...init, headers, redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location) {
      const next = new URL(location, checked);
      if (next.origin !== checked.origin) {
        headers = Object.fromEntries(Object.entries(headers).filter(([name]) => name.toLowerCase() !== "cookie"));
      }
      await response.body?.cancel?.();
      current = next.toString();
      continue;
    }
    return Object.assign(response, { finalUrl: checked.toString() });
  }
  throw blocked("Source URL redirected too many times.");
}

/** The response body as a Buffer, failing as soon as it passes `maxBytes`. */
/**
 * @param {Response} response
 * @param {number} maxBytes
 * @returns {Promise<Buffer>}
 */
export async function readBodyCapped(response, maxBytes) {
  if (!response.body) return Buffer.alloc(0);
  const reader = response.body.getReader();
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`PDF exceeds upload limit (${maxBytes} bytes).`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
}

/** A URL for the logs: origin and path only, since query strings often carry signatures or tokens. */
/** @param {string} url */
export function redactUrl(url) {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}${parsed.search ? "?…" : ""}`;
  } catch {
    return "(invalid url)";
  }
}
