// Per-socket spam guard for socket events.
// allow(socket, 'chat', { gapMs: 500, max: 8, windowMs: 10000 }) → false when the
// player is going faster than one event per gapMs, or more than max per window.
function allow(socket, key, { gapMs = 0, max = Infinity, windowMs = 10000 } = {}) {
  const now = Date.now();
  const store = socket.data.throttle || (socket.data.throttle = {});
  const list = (store[key] || []).filter((t) => now - t < windowMs);
  if (list.length && now - list[list.length - 1] < gapMs) { store[key] = list; return false; }
  if (list.length >= max) { store[key] = list; return false; }
  list.push(now);
  store[key] = list;
  return true;
}

module.exports = { allow };
