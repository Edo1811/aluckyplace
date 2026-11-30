// Phase 8 — Guild socket handlers: presence, chat, room membership.
// Registered once per socket from index.js (the auth guard there prevents
// the duplicate-listener stacking that bit us in the game modules).
//
// REST guild mutations (create/join/contribute/donate/approve) live in
// social/guild-routes.js. Fund/donation broadcasts are emitted from there.
//
// Events:
//   C→S guild:enter        — join your guild room, get presence + history
//   C→S guild:chat:send    { text }
//   C→S guild:chat:emoji   { key, i }   — send a custom emoji sticker you own
//   S→C guild:chat:message { message_id, username, text, ts }
//                       or { message_id, username, sticker: { key, i, rarity }, ts }
//   S→C guild:chat:history { messages: [...] }   (only if guild unlocked)
//   S→C guild:member:online{ user_id, online }
//   S→C guild:fund:update  { guild_id, fund_balance, unlocked }  (from guild-routes)

const { query } = require('../db');
const { redis } = require('../redis');
const { v4: uuidv4 } = require('uuid');
const { allow } = require('../util/throttle');

const CHAT_TTL = 60 * 60 * 24; // 24h, per architecture.md
const CHAT_MAX = 50;

// custom_emoji preview_key → glyph count. Keep in sync with EMOJI_PACKS in
// frontend/src/ui/emojiArt.js (that's where the art lives).
const EMOJI_GLYPHS = {
  emoji_slot_spin: 1, emoji_clover: 1, emoji_dice: 1, emoji_joker: 1,
  emoji_skull_set: 2, emoji_flame_set: 2, emoji_gem_set: 2, emoji_crown_set: 2,
  emoji_bolt_set: 2, emoji_dragon_set: 2, emoji_phoenix_set: 2, emoji_cosmic_set: 2,
};

// Open sockets per user, so closing one of two tabs doesn't show you offline.
const openSockets = new Map();

async function postChat(io, guildId, msg) {
  const key = `guild:chat:${guildId}`;
  await redis.lpush(key, JSON.stringify(msg));
  await redis.ltrim(key, 0, CHAT_MAX - 1);
  await redis.expire(key, CHAT_TTL);
  io.to(`guild:${guildId}`).emit('guild:chat:message', msg);
}

async function membershipInfo(userId) {
  const r = await query(
    `SELECT g.id, g.unlocked
     FROM guilds g JOIN guild_members gm ON gm.guild_id = g.id
     WHERE gm.user_id = $1`,
    [userId]
  );
  return r.rows[0] || null;
}

function registerGuildHandlers(io, socket) {
  if (!socket.user) return;
  const { userId, username } = socket.user;

  // Mark online (guild member lists read presence:{id})
  openSockets.set(userId, (openSockets.get(userId) || 0) + 1);
  redis.set(`presence:${userId}`, '1').catch(() => {});

  socket.on('guild:enter', async () => {
    try {
      const info = await membershipInfo(userId);
      if (!info) return;
      const room = `guild:${info.id}`;
      socket.join(room);
      socket.data.guildId = info.id;
      io.to(room).emit('guild:member:online', { user_id: userId, online: true });

      if (info.unlocked) {
        const raw = await redis.lrange(`guild:chat:${info.id}`, 0, CHAT_MAX - 1);
        const messages = (raw || [])
          .map((x) => { try { return typeof x === 'string' ? JSON.parse(x) : x; } catch { return null; } })
          .filter(Boolean)
          .reverse(); // lpush stores newest-first; reverse → chronological
        socket.emit('guild:chat:history', { messages });
      }
    } catch (e) {
      console.error('[guild:enter]', e.message);
    }
  });

  socket.on('guild:chat:send', async ({ text } = {}) => {
    try {
      if (!text || !String(text).trim()) return;
      if (!allow(socket, 'guildChat', { gapMs: 500, max: 8, windowMs: 10000 }))
        return socket.emit('guild:chat:error', { message: 'Slow down a little' });
      const info = await membershipInfo(userId);
      if (!info || !info.unlocked) return; // chat gated on the 15k unlock
      const msg = {
        message_id: uuidv4(),
        username,
        text: String(text).slice(0, 500),
        ts: Date.now(),
      };
      await postChat(io, info.id, msg);
    } catch (e) {
      console.error('[guild:chat:send]', e.message);
    }
  });

  // Custom emoji sticker — only packs you own, only glyphs that exist.
  socket.on('guild:chat:emoji', async ({ key, i } = {}) => {
    try {
      const count = Object.prototype.hasOwnProperty.call(EMOJI_GLYPHS, key) ? EMOJI_GLYPHS[key] : 0;
      if (!count || !Number.isInteger(i) || i < 0 || i >= count) return;
      if (!allow(socket, 'guildChat', { gapMs: 500, max: 8, windowMs: 10000 }))
        return socket.emit('guild:chat:error', { message: 'Slow down a little' });
      const info = await membershipInfo(userId);
      if (!info || !info.unlocked) return;
      const own = await query(
        `SELECT cc.rarity
         FROM user_cosmetics uc JOIN cosmetics_catalog cc ON cc.id = uc.cosmetic_id
         WHERE uc.user_id = $1 AND cc.category = 'custom_emoji' AND cc.preview_key = $2
         LIMIT 1`,
        [userId, key]
      );
      if (!own.rows.length) return socket.emit('guild:chat:error', { message: "You don't own that emoji pack" });
      await postChat(io, info.id, {
        message_id: uuidv4(),
        username,
        sticker: { key, i, rarity: own.rows[0].rarity },
        ts: Date.now(),
      });
    } catch (e) {
      console.error('[guild:chat:emoji]', e.message);
    }
  });

  socket.on('disconnect', () => {
    const left = (openSockets.get(userId) || 1) - 1;
    if (left > 0) return openSockets.set(userId, left); // still online in another tab
    openSockets.delete(userId);
    redis.del(`presence:${userId}`).catch(() => {});
    if (socket.data && socket.data.guildId) {
      io.to(`guild:${socket.data.guildId}`).emit('guild:member:online', { user_id: userId, online: false });
    }
  });
}

module.exports = registerGuildHandlers;
