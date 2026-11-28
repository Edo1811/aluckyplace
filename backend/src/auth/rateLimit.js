// Tiny in-memory rate limiter for the auth routes (no extra package needed).
// Counts hits per key inside a sliding window; old entries are swept every minute.
// It lives in one process's memory, which is fine for a single backend box.

const buckets = new Map();   // key -> array of hit timestamps

function hit(key, windowMs) {
  const now = Date.now();
  const list = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  list.push(now);
  buckets.set(key, list);
  return list.length;
}

function count(key, windowMs) {
  const now = Date.now();
  return (buckets.get(key) || []).filter((t) => now - t < windowMs).length;
}

function reset(key) { buckets.delete(key); }

// Seconds until the oldest hit in the window expires (for the error message).
function retryAfter(key, windowMs) {
  const list = buckets.get(key) || [];
  if (!list.length) return 0;
  return Math.max(1, Math.ceil((list[0] + windowMs - Date.now()) / 1000));
}

setInterval(() => {
  const now = Date.now();
  for (const [key, list] of buckets) {
    const fresh = list.filter((t) => now - t < 60 * 60 * 1000);
    if (fresh.length) buckets.set(key, fresh); else buckets.delete(key);
  }
}, 60 * 1000).unref();

// Behind Cloudflare the real client IP is in CF-Connecting-IP; otherwise fall back.
function clientIp(req) {
  const cf = req.headers['cf-connecting-ip'];
  if (cf) return String(cf).trim();
  const fwd = req.headers['x-forwarded-for'];
  if (fwd) return String(fwd).split(',')[0].trim();
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

module.exports = { hit, count, reset, retryAfter, clientIp };
