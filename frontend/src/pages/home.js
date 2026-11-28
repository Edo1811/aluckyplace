// Home — the AURA update.
// No dashboard: just you, lit by your own equipped aura. Your rank, your
// balance (the biggest thing on the page) and the free daily. The light's
// colour comes from your real cosmetics; its brightness from your wealth.
import { api } from '../api.js';
import { store, setUser, updateBalance } from '../store.js';
import {
  $, fmt, listen, toast, dockHTML, bindNav, playerFrame, playerName, playerBadge,
  emitBalance, onLeave, bindBalance, equippedMap,
} from '../ui/core.js';
import { auraLight } from '../cosmeticPreview.js';
import { createAuraScene } from '../ui/auraScene.js';
import { createBell } from '../ui/inbox.js';

// Mirrors backend/src/economy/daily.js — 500 × 1.7^(day-1), rounded to 10, capped at day 10
const REWARDS = Array.from({ length: 10 }, (_, i) => Math.round(500 * 1.7 ** i / 10) * 10);
const rewardFor = (day) => REWARDS[Math.min(Math.max(day, 1), REWARDS.length) - 1];
const BROKE_LINE = 1000;   // below this the light is basically out
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ordinal = (n) => { const s = ['th', 'st', 'nd', 'rd'], v = n % 100; return s[(v - 20) % 10] || s[v] || s[0]; };
const wide = () => innerWidth >= 760;

const CSS = `
.app{--ac:#10b981;--acr:16,185,129}
.app.broke{--ac:#ef4444;--acr:239,68,68}
.hm{max-width:820px;min-height:100%;margin:0 auto;padding:7vh 12px 18px;display:flex;flex-direction:column;justify-content:space-between;gap:28px}
.you{text-align:center}
.crownIco{height:26px;font-size:24px;color:#ffd97a;text-shadow:0 0 18px rgba(212,175,55,.9);opacity:0;transform:translateY(8px);transition:all .6s}
.app.top1 .crownIco{opacity:1;transform:none}
.hframe{display:flex;justify-content:center;margin-top:4px;animation:hFloat 6s ease-in-out infinite}
@keyframes hFloat{0%,100%{transform:translateY(0)}50%{transform:translateY(-7px)}}
.app.broke .hframe{opacity:.55;filter:grayscale(.8)}
.hname{margin-top:20px;line-height:1.1}
.app.broke .hname{opacity:.5}
.hbadge{margin-top:8px;min-height:4px}
.rank{display:inline-flex;align-items:baseline;gap:6px;margin-top:20px;font-size:20px;font-weight:600;color:#f0d27a;background:none;border:none;font-family:inherit;cursor:pointer;text-shadow:0 0 18px rgba(212,175,55,.35)}
.rank sup{font-size:.6em}
.rank .ch{font-size:15px;opacity:.45;transition:transform .2s}
.rank:hover .ch{transform:translateX(3px)}
.app.broke .rank{color:rgba(255,255,255,.3);text-shadow:none}
.app.top1 .rank{color:#ffe08a;text-shadow:0 0 18px rgba(212,175,55,.8)}
.odo{--dh:92px;font-variant-numeric:lining-nums tabular-nums;display:flex;justify-content:center;align-items:flex-start;margin-top:2px;font-size:74px;font-weight:700;letter-spacing:-.02em;height:var(--dh);overflow:hidden;color:#fff9ea;text-shadow:0 0 22px rgba(212,175,55,.35);transition:color .6s}
.odo .d{display:block;height:var(--dh);overflow:hidden}
.odo .d span{display:block;transition:transform .9s cubic-bezier(.2,.9,.25,1)}
.odo .d span b{display:block;height:var(--dh);line-height:var(--dh)}
.odo .sep{display:block;height:var(--dh);line-height:var(--dh)}
.odo .unit{font-size:18px;color:rgba(255,255,255,.32);margin-left:8px;line-height:var(--dh);padding-top:14px;font-weight:400;letter-spacing:.06em}
.app.broke .odo{color:rgba(255,255,255,.15);text-shadow:none}
.meta{margin-top:6px;font-size:13px;color:rgba(255,255,255,.38);display:flex;justify-content:center;align-items:center;gap:9px}
.meta .dl{font-weight:700;color:var(--em)}.meta .dl.neg{color:#f87171}.meta .dl.flat{color:rgba(255,255,255,.4);font-weight:400}
.meta .tk{display:inline-flex;align-items:center;gap:5px;color:var(--gold);font-weight:700}
.coin{width:16px;height:16px;border-radius:50%;background:radial-gradient(circle at 35% 30%,#fff3c4,#D4AF37 60%,#8a6b15);color:#3a2a00;font-style:normal;font-size:9px;display:inline-flex;align-items:center;justify-content:center;font-weight:900}
.brokeline{display:none;font-size:14px;font-style:italic;color:rgba(239,68,68,.7);margin-top:4px}
.app.broke .brokeline{display:block}
.app.broke .meta .dl,.app.broke .meta .dot{display:none}

.daily{width:100%;max-width:480px;margin:0 auto;padding:16px 18px 18px;border-radius:20px;border:1px solid var(--line);background:rgba(10,10,10,.72);display:flex;align-items:center;gap:14px}
.dl-l{flex:1;min-width:0}
.dt{font-size:15px;font-weight:700;display:flex;align-items:baseline;gap:8px}
.dt .amt{color:var(--ac)}
.ds{font-size:11px;color:rgba(255,255,255,.34);margin-top:2px}
.pips{display:flex;gap:4px;margin-top:9px}
.pips i{flex:1;height:5px;border-radius:3px;background:rgba(255,255,255,.08);position:relative;overflow:hidden}
.pips i.done{background:var(--ac)}
.pips i.today{background:rgba(var(--acr),.3)}
.pips i.today::after{content:'';position:absolute;inset:0;background:linear-gradient(90deg,transparent,rgba(255,255,255,.6),transparent);animation:pipShine 1.8s ease-in-out infinite}
@keyframes pipShine{from{transform:translateX(-100%)}to{transform:translateX(100%)}}
.claim{flex:none;padding:13px 18px;border-radius:13px;border:none;background:var(--ac);color:#03150e;font-size:14px;font-weight:700;font-family:inherit;cursor:pointer;transition:transform .15s;box-shadow:0 0 22px rgba(var(--acr),.3)}
.claim:active{transform:scale(.96)}
.app.broke .claim{color:#1a0303;animation:needIt 1.6s ease-in-out infinite}
@keyframes needIt{50%{box-shadow:0 0 34px rgba(239,68,68,.6)}}
.claim:disabled{background:rgba(255,255,255,.05);color:rgba(255,255,255,.4);border:1px solid rgba(255,255,255,.08);box-shadow:none;cursor:default;animation:none;font-variant-numeric:tabular-nums;font-size:12.5px}
.fly{position:fixed;z-index:80;font-size:24px;font-weight:900;color:var(--ac);pointer-events:none;text-shadow:0 0 16px rgba(var(--acr),.7)}
@media(min-width:760px){
  .odo{font-size:124px;--dh:154px}
  .odo .unit{font-size:24px;padding-top:26px}
  .rank{font-size:27px;margin-top:26px}
  .meta{font-size:15px}
}
`;

let daily = null, history = [], profile = null, rank = null, cdTimer = 0, scene = null, lastBal = 0;

export async function renderHome(app) {
  app.innerHTML = `<style>${CSS}</style><div class="page-load">Loading…</div>${dockHTML('home')}`;
  bindNav(app);
  const [me, d, p, h, lb] = await Promise.allSettled([
    api.get('/auth/me'), api.get('/daily'),
    api.get(`/profile/${encodeURIComponent(store.user?.username || '')}`),
    api.get('/games/history?limit=50'), api.get('/social/leaderboard'),
  ]);
  if (me.status === 'fulfilled') setUser({ ...me.value.user });
  daily = d.status === 'fulfilled' ? d.value : null;
  profile = p.status === 'fulfilled' ? p.value : null;
  history = h.status === 'fulfilled' ? h.value.results || [] : [];
  rank = lb.status === 'fulfilled' ? lb.value.me : null;

  if (!document.body.contains(app)) return;
  inject(app);
}

function inject(app) {
  const eq = profile?.equipped || {};
  const u = store.user || {};
  app.innerHTML = `<style>${CSS}</style>
  <div class="scroll"><div class="hm">
    <section class="you">
      <div class="crownIco">♛</div>
      <div class="hframe" id="hFrame">${playerFrame(u.username, eq, wide() ? 176 : 124)}</div>
      <div class="hname">${playerName(u.username, eq, wide() ? 62 : 42)}</div>
      <div class="hbadge">${playerBadge(eq)}</div>
      <div><button class="rank" id="hRank"></button></div>
      <div class="odo" id="odo"></div>
      <div class="brokeline">You had it all. Now you don't.</div>
      <div class="meta"><span class="dl" id="delta"></span><span class="dot">·</span><span class="tk"><i class="coin">A</i><span data-bal-a>${fmt(store.aBalance)}</span></span></div>
    </section>
    <div class="daily" id="daily"></div>
  </div></div>
  ${dockHTML('home')}`;
  bindNav(app);
  bindBalance();

  // the light behind you: colour from your equipped aura, brightness from your wealth
  const look = auraLight(equippedMap(eq));
  scene = createAuraScene(app, {
    anchor: () => $('hFrame'),
    look: () => look,
    mood: () => {
      const bal = Number(store.ccBalance) || 0, top1 = rank?.rank === 1;
      const warm = top1 ? 1 : clamp(Math.log10(Math.max(bal, 1) / BROKE_LINE) / 3, 0, 1);
      return { warm, lit: bal < BROKE_LINE ? 0.05 : clamp(warm * look.power, 0.08, 1.15) };
    },
  });
  createBell(app);

  $('hRank').addEventListener('click', () => window.__navigate('social'));
  lastBal = Number(store.ccBalance) || 0;
  applyState();
  setOdo(store.ccBalance, true);
  renderDelta();
  renderDaily();

  listen(window, 'resize', () => setOdo(store.ccBalance, true));
  listen(document, 'balance:updated', () => {
    const now = Number(store.ccBalance) || 0, diff = now - lastBal; lastBal = now;
    applyState(); setOdo(now);
    if (diff > 0) moneyIn(diff, look); else if (diff < 0) scene?.dip();
  });
  if (document.fonts) document.fonts.ready.then(() => { if ($('odo')) setOdo(store.ccBalance, true); });
  onLeave(() => { clearInterval(cdTimer); scene = null; });
}

// money coming in: your light flares and your balance throws sparks in your colour
function moneyIn(amount, look) {
  if (!scene) return;
  scene.flare();
  const o = $('odo')?.getBoundingClientRect(); if (!o) return;
  const n = clamp(Math.round(Math.log10(Math.max(amount, 10)) * 14), 20, 110);
  scene.burst(o.left + o.width / 2, o.top + o.height / 2, n, look.rgb, amount > 100000 ? 1.4 : 1);
  scene.burst(o.left + o.width / 2, o.top + o.height / 2, Math.round(n / 3), [246, 215, 124], 1.2);
}

const isBroke = () => Number(store.ccBalance) <= 0;
function applyState() {
  const app = document.querySelector('.app'); if (!app) return;
  app.classList.toggle('broke', isBroke());
  const top1 = rank?.rank === 1;
  app.classList.toggle('top1', top1);
  const r = $('hRank');
  if (r) r.innerHTML = top1 ? '<span>Richest on A Lucky Place</span>'
    : rank ? `<span>${fmt(rank.rank)}<sup>${ordinal(rank.rank)}</sup> richest</span><span class="ch">›</span>`
    : '<span>See the leaderboard</span><span class="ch">›</span>';
}

// ── odometer ────────────────────────────────────────────────────────────────
function setOdo(v, instant) {
  const el = $('odo'); if (!el) return;
  const want = fmt(v).split('');
  if (el.dataset.len !== String(want.length)) {
    // 8+ digit balances shrink a little so they never overflow a phone
    const digits = want.filter((c) => c !== ',').length, base = wide() ? 124 : 74;
    const size = Math.round(base * (digits <= 7 ? 1 : digits === 8 ? 0.84 : 0.7));
    el.style.fontSize = `${size}px`; el.style.setProperty('--dh', `${Math.round(size * 1.24)}px`);
    el.innerHTML = want.map((ch) => ch === ','
      ? '<span class="sep">,</span>'
      : `<span class="d"><span>${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<b>${n}</b>`).join('')}</span></span>`).join('') + '<span class="unit">CC</span>';
    el.dataset.len = want.length; instant = true;
  }
  const digits = [...el.querySelectorAll('.d > span')];
  const h = el.querySelector('.d')?.offsetHeight || 92;
  let k = 0;
  want.forEach((ch) => {
    if (ch === ',') return;
    const sp = digits[k++];
    if (instant) { sp.style.transition = 'none'; requestAnimationFrame(() => { sp.style.transition = ''; }); }
    sp.style.transform = `translateY(-${Number(ch) * h}px)`;
  });
}

function renderDelta() {
  const today = new Date().toDateString();
  const net = history.filter((r) => new Date(r.created_at).toDateString() === today).reduce((s, r) => s + (Number(r.net) || 0), 0);
  const el = $('delta'); if (!el) return;
  el.className = `dl${net < 0 ? ' neg' : net === 0 ? ' flat' : ''}`;
  el.textContent = net === 0 ? 'No games today' : `${net > 0 ? '+' : '−'}${fmt(Math.abs(net))} today`;
}

// ── free daily ──────────────────────────────────────────────────────────────
function renderDaily() {
  const el = $('daily'); if (!el) return;
  if (!daily) { el.style.display = 'none'; return; }
  const claimed = !daily.can_claim;
  const day = claimed ? daily.current_streak : daily.next_day;
  const shown = claimed ? rewardFor(day + 1) : daily.reward;
  const pips = REWARDS.map((_, i) => {
    const d = i + 1, cls = d < day || (claimed && d === day) ? 'done' : (!claimed && d === day ? 'today' : '');
    return `<i class="${cls}"></i>`;
  }).join('');
  el.style.display = '';
  el.innerHTML = `<div class="dl-l">
      <div class="dt">Free daily <span class="amt">+${fmt(shown)} CC</span></div>
      <div class="ds">${claimed ? `Day ${day} done · miss tomorrow and it resets` : isBroke() ? 'This is all you have left.' : `Day ${day} of your streak`}</div>
      <div class="pips">${pips}</div>
    </div>
    <button class="claim" id="claim" ${claimed ? 'disabled' : ''}>${claimed ? '<span id="cd"></span>' : 'Claim'}</button>`;
  clearInterval(cdTimer);
  if (claimed) {
    const tick = () => {
      const n = new Date(), m = new Date(n); m.setHours(24, 0, 0, 0);
      let s = Math.max(0, (m - n) / 1000 | 0); const hh = s / 3600 | 0; s %= 3600; const mm = s / 60 | 0; s %= 60;
      const c = $('cd'); if (c) c.textContent = `${hh}h ${String(mm).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
    };
    tick(); cdTimer = setInterval(tick, 1000);
  } else $('claim').addEventListener('click', claim);
}
async function claim() {
  const btn = $('claim'); btn.disabled = true; btn.textContent = 'Claiming…';
  try {
    const data = await api.post('/daily/claim');
    const b = btn.getBoundingClientRect(), o = $('odo').getBoundingClientRect();
    const f = document.createElement('div'); f.className = 'fly'; f.textContent = `+${fmt(data.reward)}`;
    f.style.left = `${b.left + b.width / 2 - 34}px`; f.style.top = `${b.top}px`; document.body.appendChild(f);
    f.animate([{ transform: 'translate(0,0) scale(1)', opacity: 1 },
      { transform: `translate(${o.left + o.width / 2 - b.left - b.width / 2}px,${o.top - b.top + 24}px) scale(1.6)`, opacity: 0.1 }],
    { duration: 800, easing: 'cubic-bezier(.5,0,.3,1)' }).onfinish = () => {
      f.remove();
      updateBalance({ cc_balance: data.cc_balance, a_balance: data.a_balance });
      daily = { ...daily, can_claim: false, current_streak: data.new_streak };
      emitBalance(); renderDaily();
      toast(`Day ${data.new_streak} claimed · +${fmt(data.reward)} CC`, 'em');
    };
  } catch (err) {
    toast(err.message || 'Failed to claim', 'red');
    btn.disabled = false; btn.textContent = 'Claim';
  }
}
