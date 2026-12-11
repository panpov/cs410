// Campus gate for the Cloud Function. The proxy appends the real client address, so only the last
// X-Forwarded-For entry is trusted. Earlier entries are caller-controlled.
export const ALLOWED_CIDRS = ["150.209.0.0/16"];

// TEMPORARY: set true only while checking the address seen on campus versus
// off campus. The seen address is added to the HTTP response and is never logged.
export const DEBUG_ECHO_IP = false;

/** @param {string} ip @returns {number|null} Unsigned IPv4, or null when the text is not a dotted address. */
export function ipv4ToInt(ip) {
  if (typeof ip !== "string") return null;
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let value = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith("0")) return null;
    const octet = Number(part);
    if (octet > 255) return null;
    value = (value * 256) + octet;
  }
  return value >>> 0;
}

/** @param {string} ip @param {string} cidr @returns {boolean} */
export function cidrContains(ip, cidr) {
  if (typeof cidr !== "string") return false;
  const slash = cidr.indexOf("/");
  if (slash < 0) return false;
  const bits = Number(cidr.slice(slash + 1));
  if (!Number.isInteger(bits) || bits < 0 || bits > 32) return false;
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(cidr.slice(0, slash));
  if (ipInt == null || baseInt == null) return false;
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

// Last hop only. IPv6, blanks, and anything that is not a dotted IPv4 address
// are rejected by returning null.
/** @param {string} header X-Forwarded-For. @returns {string|null} The last IPv4 hop. */
export function clientAddress(header) {
  if (typeof header !== "string") return null;
  const parts = header.split(",").map((part) => part.trim()).filter(Boolean);
  if (!parts.length) return null;
  const last = parts[parts.length - 1];
  if (last.includes(":")) return null;
  if (ipv4ToInt(last) == null) return null;
  return last;
}

/** @param {string} ip @param {string[]} [cidrs] @returns {boolean} */
export function addressAllowed(ip, cidrs = ALLOWED_CIDRS) {
  if (ipv4ToInt(ip) == null) return false;
  return cidrs.some((cidr) => cidrContains(ip, cidr));
}
