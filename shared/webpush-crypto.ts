import type { CoachStore } from './db-interface.ts';

export interface WebPushPayload {
  title: string;
  body: string;
  url?: string;
  tag?: string;
}

export interface VapidEnv {
  publicKey?: string | null;
  privateKey?: string | null;
  subject?: string | null;
}

function b64uEncode(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function b64uDecode(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (str.length % 4)) % 4);
  const bin = atob(padded);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

async function hkdfSha256(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  length: number
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', toArrayBuffer(ikm), 'HKDF', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'HKDF', hash: 'SHA-256', salt: toArrayBuffer(salt), info: toArrayBuffer(info) },
    key,
    length * 8
  );
  return new Uint8Array(bits);
}

/**
 * Encrypts a UTF-8 Web Push payload per RFC 8291 (`aes128gcm` content encoding)
 * using standard Web Crypto — runs natively in Cloudflare Workers and Node 22.
 */
export async function encryptWebPushPayload(
  payloadText: string,
  p256dhB64u: string,
  authB64u: string
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const uaPublicBytes = b64uDecode(p256dhB64u);
  const authSecret = b64uDecode(authB64u);

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    toArrayBuffer(uaPublicBytes),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const localPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', localPair.publicKey));
  const sharedBits = await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaPublicKey },
    localPair.privateKey,
    256
  );
  const ecdhSecret = new Uint8Array(sharedBits);

  const keyInfo = concatBytes(enc.encode('WebPush: info\0'), uaPublicBytes, asPublicBytes);
  const ikm = await hkdfSha256(authSecret, ecdhSecret, keyInfo, 32);

  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);

  const cek = await hkdfSha256(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfSha256(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);

  const aesKey = await crypto.subtle.importKey('raw', toArrayBuffer(cek), 'AES-GCM', false, ['encrypt']);
  const paddedPlaintext = concatBytes(enc.encode(payloadText), new Uint8Array([0x02]));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: toArrayBuffer(nonce) }, aesKey, toArrayBuffer(paddedPlaintext))
  );

  // RFC 8188 header: salt(16) || rs(4, 4096 BE) || idlen(1, 65) || keyid(asPublicBytes)
  const header = new Uint8Array(16 + 4 + 1 + asPublicBytes.length);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = asPublicBytes.length;
  header.set(asPublicBytes, 21);

  return concatBytes(header, ciphertext);
}

/**
 * Signs an ES256 VAPID JWT per RFC 8292 using uncompressed P-256 public key + raw private scalar `d`.
 */
export async function buildVapidAuthHeader(
  endpoint: string,
  vapid: { publicKey: string; privateKey: string; subject: string }
): Promise<string> {
  const enc = new TextEncoder();
  const origin = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 60 * 60;

  const headerB64 = b64uEncode(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payloadB64 = b64uEncode(
    enc.encode(JSON.stringify({ aud: origin, exp, sub: vapid.subject }))
  );
  const signingInput = `${headerB64}.${payloadB64}`;

  const pubBytes = b64uDecode(vapid.publicKey);
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    throw new Error('VAPID_PUBLIC_KEY must be an uncompressed 65-byte P-256 key.');
  }
  const x = b64uEncode(pubBytes.slice(1, 33));
  const y = b64uEncode(pubBytes.slice(33, 65));

  const jwk: JsonWebKey = {
    kty: 'EC',
    crv: 'P-256',
    x,
    y,
    d: vapid.privateKey,
    ext: true,
    key_ops: ['sign'],
  };

  const privateKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  const signature = new Uint8Array(
    await crypto.subtle.sign(
      { name: 'ECDSA', hash: 'SHA-256' },
      privateKey,
      toArrayBuffer(enc.encode(signingInput))
    )
  );
  const jwt = `${signingInput}.${b64uEncode(signature)}`;
  return `vapid t=${jwt}, k=${vapid.publicKey}`;
}

export async function sendWebPushViaFetch(
  store: CoachStore,
  vapidEnv: VapidEnv,
  payload: WebPushPayload
): Promise<{ sent: number; failed: number; removed: number; configured: boolean }> {
  const publicKey = vapidEnv.publicKey?.trim();
  const privateKey = vapidEnv.privateKey?.trim();
  const subject = vapidEnv.subject?.trim() || 'mailto:coach@example.com';
  if (!publicKey || !privateKey) {
    return { sent: 0, failed: 0, removed: 0, configured: false };
  }

  const subs = await store.listPushSubscriptions();
  if (subs.length === 0) {
    return { sent: 0, failed: 0, removed: 0, configured: true };
  }

  const serialized = JSON.stringify({
    title: payload.title,
    body: payload.body,
    url: payload.url ?? '/?screen=today',
    tag: payload.tag ?? 'leetcode-coach',
  });

  let sent = 0;
  let failed = 0;
  let removed = 0;

  for (const sub of subs) {
    try {
      const [bodyBytes, authorization] = await Promise.all([
        encryptWebPushPayload(serialized, sub.p256dh, sub.auth),
        buildVapidAuthHeader(sub.endpoint, { publicKey, privateKey, subject }),
      ]);
      const res = await fetch(sub.endpoint, {
        method: 'POST',
        headers: {
          Authorization: authorization,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '21600',
        },
        body: toArrayBuffer(bodyBytes),
      });
      if (res.status === 404 || res.status === 410) {
        await store.deletePushSubscription(sub.endpoint);
        removed++;
      } else if (res.ok || res.status === 201 || res.status === 202) {
        sent++;
        await store.upsertPushSubscription({
          ...sub,
          lastUsedAt: new Date().toISOString(),
        });
      } else {
        failed++;
      }
    } catch {
      failed++;
    }
  }

  return { sent, failed, removed, configured: true };
}
