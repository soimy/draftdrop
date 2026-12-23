const SLUG_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

export function toHex(buffer: ArrayBuffer | Uint8Array): string {
  const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
    const binary = atob(padded);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function genId(prefix = ""): string {
  const raw = toHex(randomBytes(8));
  return prefix ? `${prefix}_${raw}` : raw;
}

export function genSlug(length = 8): string {
  const chars: string[] = [];
  const limit = Math.floor(256 / SLUG_ALPHABET.length) * SLUG_ALPHABET.length;
  while (chars.length < length) {
    const bytes = randomBytes(length * 2);
    for (const b of bytes) {
      if (b < limit && chars.length < length) {
        chars.push(SLUG_ALPHABET[b % SLUG_ALPHABET.length]);
      }
    }
  }
  return chars.join("");
}

export function genPin(): string {
  const buf = new Uint32Array(1);
  // Rejection sampling avoids modulo bias across 0..9999
  const max = Math.floor(0x100000000 / 10000) * 10000;
  while (true) {
    crypto.getRandomValues(buf);
    if (buf[0] < max) {
      return String(buf[0] % 10000).padStart(4, "0");
    }
  }
}

export function genApiKey(): string {
  return `dd_k_${toHex(randomBytes(24))}`;
}

export async function sha256Hex(data: string | ArrayBuffer | Uint8Array): Promise<string> {
  const input = typeof data === "string"
    ? new TextEncoder().encode(data)
    : data instanceof Uint8Array
      ? data
      : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return toHex(digest);
}

export async function timingSafeEqualStr(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}
