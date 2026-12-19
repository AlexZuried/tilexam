/* Pure identity helpers for Telegram Serverless.
 *
 * The runtime does not provide Node's `crypto` module.  This file therefore
 * contains a small, dependency-free SHA-256/HMAC implementation.  The secret
 * is supplied by the server-only config module; it is never sent to a Mini
 * App.  Account IDs are collision-checked numeric IDs derived from keyed HMAC
 * candidates, not sequential counters.  The Telegram ID remains in the private
 * profile row and the backend looks up the stored account row for every call.
 */

const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

function rotateRight(value, bits) {
  return (value >>> bits) | (value << (32 - bits));
}

/* Encode UTF-8 without relying on Node Buffer or a browser-only global. */
function utf8Bytes(value) {
  const input = String(value == null ? '' : value);
  const out = [];
  for (let i = 0; i < input.length; i++) {
    let code = input.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        i++;
      } else {
        code = 0xfffd;
      }
    } else if (code >= 0xd800 && code <= 0xdfff) {
      // Match TextEncoder/Node for an unpaired surrogate.
      code = 0xfffd;
    }
    if (code <= 0x7f) {
      out.push(code);
    } else if (code <= 0x7ff) {
      out.push(0xc0 | (code >>> 6), 0x80 | (code & 0x3f));
    } else if (code <= 0xffff) {
      out.push(0xe0 | (code >>> 12), 0x80 | ((code >>> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      out.push(
        0xf0 | (code >>> 18),
        0x80 | ((code >>> 12) & 0x3f),
        0x80 | ((code >>> 6) & 0x3f),
        0x80 | (code & 0x3f)
      );
    }
  }
  return out;
}

function sha256Bytes(input) {
  const bytes = Array.from(input || []);
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  for (let shift = 24; shift >= 0; shift -= 8) bytes.push((high >>> shift) & 0xff);
  for (let shift = 24; shift >= 0; shift -= 8) bytes.push((low >>> shift) & 0xff);

  const hash = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19
  ];
  const words = new Array(64);

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const at = offset + i * 4;
      words[i] = ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const x = words[i - 15];
      const y = words[i - 2];
      const s0 = rotateRight(x, 7) ^ rotateRight(x, 18) ^ (x >>> 3);
      const s1 = rotateRight(y, 17) ^ rotateRight(y, 19) ^ (y >>> 10);
      words[i] = (words[i - 16] + s0 + words[i - 7] + s1) >>> 0;
    }

    let a = hash[0], b = hash[1], c = hash[2], d = hash[3];
    let e = hash[4], f = hash[5], g = hash[6], h = hash[7];
    for (let i = 0; i < 64; i++) {
      const s1 = rotateRight(e, 6) ^ rotateRight(e, 11) ^ rotateRight(e, 25);
      const choose = (e & f) ^ (~e & g);
      const temp1 = (h + s1 + choose + SHA256_K[i] + words[i]) >>> 0;
      const s0 = rotateRight(a, 2) ^ rotateRight(a, 13) ^ rotateRight(a, 22);
      const majority = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (s0 + majority) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0;
      d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    hash[0] = (hash[0] + a) >>> 0;
    hash[1] = (hash[1] + b) >>> 0;
    hash[2] = (hash[2] + c) >>> 0;
    hash[3] = (hash[3] + d) >>> 0;
    hash[4] = (hash[4] + e) >>> 0;
    hash[5] = (hash[5] + f) >>> 0;
    hash[6] = (hash[6] + g) >>> 0;
    hash[7] = (hash[7] + h) >>> 0;
  }

  const out = [];
  hash.forEach(word => {
    out.push((word >>> 24) & 0xff, (word >>> 16) & 0xff, (word >>> 8) & 0xff, word & 0xff);
  });
  return out;
}

function hmacSha256Bytes(secret, message) {
  let key = utf8Bytes(secret);
  if (key.length > 64) key = sha256Bytes(key);
  while (key.length < 64) key.push(0);
  const inner = new Array(64);
  const outer = new Array(64);
  for (let i = 0; i < 64; i++) {
    inner[i] = key[i] ^ 0x36;
    outer[i] = key[i] ^ 0x5c;
  }
  return sha256Bytes(outer.concat(sha256Bytes(inner.concat(utf8Bytes(message)))));
}

function base64Url(bytes) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += alphabet[(triple >>> 18) & 63] + alphabet[(triple >>> 12) & 63];
    if (i + 1 < bytes.length) out += alphabet[(triple >>> 6) & 63];
    if (i + 2 < bytes.length) out += alphabet[triple & 63];
  }
  return out;
}

export function normalizeTelegramId(value) {
  const id = String(value == null ? '' : value).trim();
  if (!/^\d{1,20}$/.test(id) || /^0+$/.test(id)) {
    throw new Error('Invalid Telegram user id');
  }
  return id.replace(/^0+(?=\d)/, '');
}

export function normalizeChatId(value) {
  if (value == null || value === '') return null;
  const id = String(value).trim();
  if (!/^-?\d{1,20}$/.test(id)) throw new Error('Invalid Telegram chat id');
  return id;
}

/* A minimum of 32 bytes is required so a short/password-like value cannot
 * accidentally become the universal account-ID key. */
export function assertIdentitySecret(secret) {
  const value = String(secret || '');
  if (utf8Bytes(value).length < 32) {
    throw new Error('ACCOUNT_ID_SECRET must contain at least 32 UTF-8 bytes');
  }
  return value;
}

/* Generate a numeric candidate without exposing a reversible Telegram ID.
 * The repository retries with a different counter if the candidate is already
 * taken.  Six digits keeps automatic account IDs distinct from the longer,
 * admin-assigned member numbers; no sequential counter is used. */
export function accountIdCandidate(tgId, secret, attempt) {
  const id = normalizeTelegramId(tgId);
  const key = assertIdentitySecret(secret);
  const counter = Math.max(0, Math.floor(Number(attempt) || 0));
  const digest = hmacSha256Bytes(key, 'tilexam/account/v2/' + id + '/' + counter);
  let value = 0;
  for (let i = 0; i < 4; i++) value = (value * 256 + digest[i]) >>> 0;
  return 100000 + (value % 900000);
}

/* Backwards-compatible name for local callers; the returned value is numeric. */
export function accountIdForTelegramId(tgId, secret, attempt) {
  return accountIdCandidate(tgId, secret, attempt || 0);
}

/* Approved product rule: only a correct, machine-graded answer earns XP.
 * Incorrect and explicitly self-assessed attempts earn zero. */
export const XP_PER_CORRECT_ANSWER = 10;

/* Approved cumulative XP thresholds: level 1 starts at 0, level 2 at 100,
 * level 3 at 300, level 4 at 600, etc. Advancing from level L costs 100 * L XP,
 * so the requirement grows instead of every level costing the same 100 XP. */
export function xpForLevel(level) {
  const value = Math.max(1, Math.floor(Number(level) || 1));
  return 50 * (value - 1) * value;
}

export function levelForXp(xp) {
  const safeXp = Math.max(0, Math.floor(Number(xp) || 0));
  let level = 1;
  while (level < 10000 && safeXp >= xpForLevel(level + 1)) level++;
  return level;
}

export function nextLevelXp(level) {
  return xpForLevel(Math.max(1, Math.floor(Number(level) || 1)) + 1);
}

export function utcDay(unixSeconds) {
  return new Date(Number(unixSeconds) * 1000).toISOString().slice(0, 10);
}

/* Exported for the local test suite; not used by the Mini App. */
export const _test = { sha256Bytes, hmacSha256Bytes, base64Url, utf8Bytes };
