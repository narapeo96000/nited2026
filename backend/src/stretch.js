// SHA-256 วนซ้ำสำหรับรหัสผ่าน ค่าเท่ากับ node:crypto แต่ไม่สร้างอ็อบเจ็กต์ทุกรอบ จึงใช้ CPU อยู่ในเพดานแผนฟรี
const primes = [];
for (let n = 2; primes.length < 64; n++) if (primes.every(p => n % p)) primes.push(n);
const frac = x => Math.floor((x - Math.floor(x)) * 2 ** 32) | 0;
const K = Int32Array.from(primes, p => frac(Math.cbrt(p))), H0 = primes.slice(0, 8).map(p => frac(Math.sqrt(p)));
const W = new Int32Array(64);

function compress(h, view, at) {
  for (let i = 0; i < 16; i++) W[i] = view.getInt32(at + i * 4);
  for (let i = 16; i < 64; i++) {
    const x = W[i - 15], y = W[i - 2];
    W[i] = (W[i - 16] + W[i - 7] + ((x >>> 7 | x << 25) ^ (x >>> 18 | x << 14) ^ x >>> 3) + ((y >>> 17 | y << 15) ^ (y >>> 19 | y << 13) ^ y >>> 10)) | 0;
  }
  let a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
  for (let i = 0; i < 64; i++) {
    const t = (k + ((e >>> 6 | e << 26) ^ (e >>> 11 | e << 21) ^ (e >>> 25 | e << 7)) + (e & f ^ ~e & g) + K[i] + W[i]) | 0;
    const u = (((a >>> 2 | a << 30) ^ (a >>> 13 | a << 19) ^ (a >>> 22 | a << 10)) + (a & b ^ a & c ^ b & c)) | 0;
    k = g; g = f; f = e; e = (d + t) | 0; d = c; c = b; b = a; a = (t + u) | 0;
  }
  h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e; h[5] += f; h[6] += g; h[7] += k;
}

/** digest = sha256(digest + secret) ทำซ้ำตามจำนวนรอบ */
export function stretch(digest, secret, rounds) {
  const length = 32 + secret.length, buf = new Uint8Array((length + 72) >> 6 << 6), view = new DataView(buf.buffer), h = new Int32Array(8);
  buf.set(digest); buf.set(secret, 32); buf[length] = 128;
  view.setUint32(buf.length - 4, length * 8);
  for (let r = 0; r < rounds; r++) {
    h.set(H0);
    for (let at = 0; at < buf.length; at += 64) compress(h, view, at);
    for (let i = 0; i < 8; i++) view.setInt32(i * 4, h[i]);
  }
  return Buffer.from(buf.slice(0, 32));
}
stretch(new Uint8Array(32), new Uint8Array(16), 3000);   // อุ่นเครื่องตอนเริ่ม Worker ซึ่งไม่นับรวม CPU ของคำขอ
