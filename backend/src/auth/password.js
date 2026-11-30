// Password hashing with Node's built-in scrypt. It runs on libuv's thread pool,
// so a signup rush no longer blocks the event loop the way pure-JS bcryptjs
// (~300ms of main-thread work per hash at cost 12) did.
//
// Format: scrypt$N$r$p$saltB64$hashB64. Old bcrypt hashes ($2a$/$2b$) still
// verify through bcryptjs and get rehashed to scrypt on the next good login.

const crypto = require('crypto');
const bcrypt = require('bcryptjs');

const N = 16384, R = 8, P = 1, KEYLEN = 64;

function scrypt(password, salt, n, r, p) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, KEYLEN, { N: n, r, p, maxmem: 64 * 1024 * 1024 }, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

async function hash(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, N, R, P);
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${key.toString('base64')}`;
}

/** → { ok, rehash } — rehash is true when the stored hash is an old format. */
async function verify(password, stored) {
  if (typeof stored !== 'string') return { ok: false, rehash: false };
  if (stored.startsWith('scrypt$')) {
    const [, n, r, p, saltB64, keyB64] = stored.split('$');
    const expected = Buffer.from(keyB64, 'base64');
    const key = await scrypt(password, Buffer.from(saltB64, 'base64'), Number(n), Number(r), Number(p));
    const ok = key.length === expected.length && crypto.timingSafeEqual(key, expected);
    return { ok, rehash: ok && (Number(n) !== N || Number(r) !== R || Number(p) !== P) };
  }
  const ok = await bcrypt.compare(password, stored);
  return { ok, rehash: ok };
}

module.exports = { hash, verify };
