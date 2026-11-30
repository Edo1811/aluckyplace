// In-memory stand-in for the old Upstash client. Everything runs in one process
// on one box, so a Map does the same job without 3 HTTP requests per chat
// message. Same async API as the subset of @upstash/redis we used, so callers
// didn't change. Data is gone after a restart (guild chat history, presence),
// which is fine: chat already expired after 24h and presence is rebuilt on connect.

const store = new Map();   // key -> { v, exp }   v: string | number | array

function live(key) {
  const e = store.get(key);
  if (!e) return null;
  if (e.exp && e.exp <= Date.now()) { store.delete(key); return null; }
  return e;
}

const redis = {
  async ping() { return 'PONG'; },
  async get(key) { const e = live(key); return e ? e.v : null; },
  async mget(...keys) { return keys.map((k) => { const e = live(k); return e ? e.v : null; }); },
  async set(key, value) { store.set(key, { v: value, exp: 0 }); return 'OK'; },
  async del(...keys) { let n = 0; for (const k of keys) if (store.delete(k)) n++; return n; },
  async incr(key) {
    const e = live(key);
    const v = (e ? Number(e.v) || 0 : 0) + 1;
    store.set(key, { v, exp: e ? e.exp : 0 });
    return v;
  },
  async expire(key, seconds) {
    const e = live(key);
    if (!e) return 0;
    e.exp = Date.now() + seconds * 1000;
    return 1;
  },
  async lpush(key, ...values) {
    const e = live(key) || { v: [], exp: 0 };
    if (!Array.isArray(e.v)) e.v = [];
    for (const x of values) e.v.unshift(x);
    store.set(key, e);
    return e.v.length;
  },
  async ltrim(key, start, stop) {
    const e = live(key);
    if (!e || !Array.isArray(e.v)) return 'OK';
    e.v = e.v.slice(start, stop < 0 ? e.v.length + stop + 1 : stop + 1);
    return 'OK';
  },
  async lrange(key, start, stop) {
    const e = live(key);
    if (!e || !Array.isArray(e.v)) return [];
    return e.v.slice(start, stop < 0 ? e.v.length + stop + 1 : stop + 1);
  },
};

// Sweep expired keys so nothing piles up.
setInterval(() => { for (const k of store.keys()) live(k); }, 10 * 60 * 1000).unref();

async function ping() { return (await redis.ping()) === 'PONG'; }

module.exports = { redis, ping };
