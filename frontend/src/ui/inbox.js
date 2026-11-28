// The notification bell + inbox (home page, top-right).
// Types: donation, guild, invite, achievement, sale, update, survey.
// Opening the inbox marks everything read; read notifications delete
// themselves a day later (server side). Surveys get two option buttons,
// invites get Accept / Decline while the challenge is still open.
import { api } from '../api.js';
import socket from '../socket.js';
import { $, esc, toast, timeAgo, onLeave, every } from './core.js';

const TYPES = {
  donation:    { icon: '💸', tint: '#D4AF37' },
  guild:       { icon: '🏰', tint: '#10b981' },
  invite:      { icon: '⚔️', tint: '#60a5fa' },
  achievement: { icon: '🏆', tint: '#f6d77c' },
  update:      { icon: '📣', tint: '#a78bfa' },
  sale:        { icon: '🛒', tint: '#34d399' },
  survey:      { icon: '📊', tint: '#f472b6' },
};
const READ_TTL = 24 * 3600 * 1000;
const left = (ms) => ms >= 3600000 ? `${Math.ceil(ms / 3600000)}h` : `${Math.max(1, Math.ceil(ms / 60000))}m`;

const CSS = `
.bell{position:fixed;top:calc(12px + env(safe-area-inset-top));right:12px;z-index:30;width:44px;height:44px;border-radius:50%;display:grid;place-items:center;background:rgba(12,12,12,.72);border:1px solid rgba(255,255,255,.1);cursor:pointer;transition:border-color .2s}
.bell:hover{border-color:rgba(255,255,255,.22)}
.bell svg{transform-origin:50% 3px}
.bell.ring svg{animation:bellRing 1s ease}
@keyframes bellRing{10%{transform:rotate(18deg)}25%{transform:rotate(-16deg)}40%{transform:rotate(12deg)}55%{transform:rotate(-8deg)}70%{transform:rotate(4deg)}85%{transform:rotate(-2deg)}}
.bell .cnt{position:absolute;top:-4px;right:-4px;min-width:19px;height:19px;padding:0 5px;border-radius:10px;background:#ef4444;color:#fff;font:700 10.5px/19px system-ui,sans-serif;text-align:center;box-shadow:0 0 0 2px #050505,0 0 12px rgba(239,68,68,.6);transform:scale(0);transition:transform .25s cubic-bezier(.3,1.6,.5,1)}
.bell .cnt.on{transform:scale(1)}
.nveil{position:fixed;inset:0;z-index:61;background:rgba(0,0,0,.55);opacity:0;pointer-events:none;transition:opacity .25s}
.nveil.on{opacity:1;pointer-events:auto}
.inbox{position:fixed;left:0;right:0;bottom:0;z-index:62;max-height:74vh;display:flex;flex-direction:column;border-radius:22px 22px 0 0;background:#0b0b0b;border:1px solid rgba(255,255,255,.09);border-bottom:none;box-shadow:0 -20px 60px rgba(0,0,0,.6);transform:translateY(105%);transition:transform .35s cubic-bezier(.2,1,.3,1);font-family:'Playfair Display',Georgia,serif}
.inbox.on{transform:none}
.ib-h{display:flex;align-items:baseline;justify-content:space-between;padding:18px 18px 12px;border-bottom:1px solid rgba(255,255,255,.06)}
.ib-h h3{font-size:19px}
.ib-h span{font-size:11.5px;color:rgba(255,255,255,.35)}
.ib-list{overflow-y:auto;scrollbar-width:none;padding-bottom:calc(10px + env(safe-area-inset-bottom))}
.ib-list::-webkit-scrollbar{display:none}
.ib-empty{padding:40px 20px;text-align:center;font-style:italic;color:rgba(255,255,255,.3);font-size:13px}
.nt{display:flex;gap:12px;padding:14px 18px;border-bottom:1px solid rgba(255,255,255,.04);transition:background .6s}
.nt.new{background:rgba(16,185,129,.045)}
.nt .ni{flex:none;width:38px;height:38px;border-radius:50%;display:grid;place-items:center;font-size:17px}
.nt .nb{flex:1;min-width:0}
.nt .ntt{font-size:14px;font-weight:700;line-height:1.3}
.nt .ntx{font-size:12.5px;color:rgba(255,255,255,.5);margin-top:2px;line-height:1.45;word-wrap:break-word}
.nt .ntm{font-size:10.5px;color:rgba(255,255,255,.28);margin-top:5px;font-family:system-ui,sans-serif}
.nt .ndot{flex:none;width:8px;height:8px;border-radius:50%;background:#10b981;margin-top:6px;box-shadow:0 0 8px rgba(16,185,129,.8);transition:opacity .6s,transform .6s}
.nt .ndot.gone{opacity:0;transform:scale(0)}
.nacts{display:flex;gap:7px;margin-top:10px}
.nacts button{flex:1;padding:9px 10px;border-radius:10px;font-size:12.5px;font-weight:700;background:rgba(255,255,255,.05);border:1px solid rgba(255,255,255,.1);color:rgba(255,255,255,.75);font-family:inherit;cursor:pointer;transition:all .2s}
.nacts button.pri{background:#10b981;border-color:transparent;color:#03150e}
.nacts button.opt:hover:not(:disabled){border-color:rgba(244,114,182,.5)}
.nacts button.picked{background:rgba(244,114,182,.16);border-color:rgba(244,114,182,.6);color:#f9a8d4}
.nacts button:disabled{cursor:default}
.nacts button.dim{opacity:.35}
.nres{margin-top:8px;font-size:12px;font-weight:700;color:#f9a8d4}
.nres.ok{color:#10b981}.nres.no{color:rgba(255,255,255,.4)}
@media (min-width:760px){
  .bell{top:18px;right:18px;width:48px;height:48px}
  .nveil{background:transparent}
  .inbox{left:auto;right:18px;top:76px;bottom:auto;width:390px;max-height:70vh;border-radius:18px;border-bottom:1px solid rgba(255,255,255,.09);transform:translateY(-8px) scale(.98);opacity:0;pointer-events:none;transition:transform .22s ease,opacity .22s ease;transform-origin:top right}
  .inbox.on{transform:none;opacity:1;pointer-events:auto}
}`;

export function createBell(app) {
  if (!document.getElementById('inbox-css')) {
    const st = document.createElement('style'); st.id = 'inbox-css'; st.textContent = CSS; document.head.appendChild(st);
  }
  const wrap = document.createElement('div');
  wrap.innerHTML = `<button class="bell" id="bell" aria-label="Notifications">
      <svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="white" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8.5a5 5 0 0110 0c0 4 1.6 5.5 1.6 5.5H3.4S5 12.5 5 8.5z"/><path d="M8.2 16.6a2 2 0 003.6 0"/></svg>
      <span class="cnt" id="bellCnt"></span></button>
    <div class="nveil" id="nveil"></div>
    <div class="inbox" id="inbox"><div class="ib-h"><h3>Notifications</h3><span id="ibSub"></span></div><div class="ib-list" id="ibList"></div></div>`;
  app.append(...wrap.children);

  let items = [], open = false, fresh = new Set();

  const paintBell = () => {
    const n = items.filter((x) => !x.read_at).length, c = $('bellCnt'); if (!c) return;
    c.textContent = n > 9 ? '9+' : n; c.classList.toggle('on', n > 0);
  };
  const ring = () => { const b = $('bell'); if (!b) return; b.classList.remove('ring'); void b.offsetWidth; b.classList.add('ring'); };

  async function load() {
    try { const r = await api.get('/notifications'); items = r.items || []; paintBell(); if (open) paintList(); }
    catch { /* offline: keep what we have */ }
  }

  function paintList() {
    const list = $('ibList'); if (!list) return;
    const now = Date.now();
    $('ibSub').textContent = items.length ? `${items.length} · read ones clear after a day` : '';
    if (!items.length) { list.innerHTML = '<div class="ib-empty">Nothing here yet.</div>'; return; }
    list.innerHTML = items.map((n) => {
      const t = TYPES[n.type] || TYPES.update, isNew = fresh.has(n.id), readAt = n.read_at ? new Date(n.read_at).getTime() : 0;
      const meta = `${timeAgo(n.created_at)}${readAt && !isNew ? ` · clears in ${left(readAt + READ_TTL - now)}` : ''}`;
      let extra = '';
      if (n.type === 'invite') {
        const d = n.data || {}, live = d.expires_at && d.expires_at > now;
        extra = n.answer ? `<div class="nres ${n.answer === 'Accepted' ? 'ok' : 'no'}">${n.answer === 'Accepted' ? 'Accepted · starting the match…' : 'Declined'}</div>`
          : live ? `<div class="nacts"><button data-id="${n.id}" data-do="decline">Decline</button><button class="pri" data-id="${n.id}" data-do="accept">Accept</button></div>`
          : '<div class="nres no">Expired</div>';
      }
      if (n.type === 'survey' && n.survey) {
        const sv = n.survey, voted = sv.my_vote !== null && sv.my_vote !== undefined;
        extra = `<div class="nacts">${(sv.options || []).slice(0, 2).map((o, i) =>
          `<button class="opt${voted && sv.my_vote === i ? ' picked' : voted ? ' dim' : ''}" data-id="${n.id}" data-do="vote" data-i="${i}" ${voted || sv.closed ? 'disabled' : ''}>${esc(o)}</button>`).join('')}</div>
          ${voted ? `<div class="nres">You voted: ${esc(sv.options[sv.my_vote])}</div>` : sv.closed ? '<div class="nres no">Closed</div>' : ''}`;
      }
      return `<div class="nt${isNew ? ' new' : ''}">
        <div class="ni" style="background:${t.tint}1f;border:1px solid ${t.tint}44">${t.icon}</div>
        <div class="nb"><div class="ntt">${esc(n.title)}</div>${n.text ? `<div class="ntx">${esc(n.text)}</div>` : ''}${extra}<div class="ntm">${esc(meta)}</div></div>
        ${isNew ? '<span class="ndot"></span>' : ''}</div>`;
    }).join('');
  }

  function show() {
    open = true;
    fresh = new Set(items.filter((n) => !n.read_at).map((n) => n.id));
    paintList();
    $('inbox').classList.add('on'); $('nveil').classList.add('on');
    if (fresh.size) {
      const at = new Date().toISOString();
      items.forEach((n) => { if (!n.read_at) n.read_at = at; });
      paintBell();
      api.post('/notifications/read').catch(() => {});
      setTimeout(() => document.querySelectorAll('.nt .ndot').forEach((d) => d.classList.add('gone')), 1400);
      setTimeout(() => { document.querySelectorAll('.nt.new').forEach((r) => r.classList.remove('new')); fresh = new Set(); }, 2600);
    }
    load();
  }
  function close() { open = false; $('inbox')?.classList.remove('on'); $('nveil')?.classList.remove('on'); }

  async function act(e) {
    const b = e.target.closest('button[data-do]'); if (!b) return;
    e.stopPropagation();
    const n = items.find((x) => String(x.id) === b.dataset.id); if (!n) return;
    if (b.dataset.do === 'vote') {
      if (n.survey.my_vote !== null && n.survey.my_vote !== undefined) return;
      try {
        const r = await api.post(`/notifications/${n.id}/vote`, { choice: Number(b.dataset.i) });
        n.survey.my_vote = r.my_vote; toast('Vote recorded', 'em');
      } catch (err) { toast(err.message || 'Could not vote', 'red'); }
    }
    if (b.dataset.do === 'accept' || b.dataset.do === 'decline') {
      const accept = b.dataset.do === 'accept';
      socket.emit(accept ? 'friendly:accept' : 'friendly:decline', { challenge_id: n.data.challenge_id });
      n.answer = accept ? 'Accepted' : 'Declined';
    }
    paintList();
  }

  $('bell').addEventListener('click', (e) => { e.stopPropagation(); open ? close() : show(); });
  $('nveil').addEventListener('click', close);
  $('ibList').addEventListener('click', act);
  const outside = (e) => { if (open && !$('inbox')?.contains(e.target)) close(); };
  document.addEventListener('click', outside);

  // live: a new one rings the bell; broadcasts (updates, surveys) trigger a refetch
  const onNew = (n) => { if (!n || !n.id) return; items = [n, ...items.filter((x) => x.id !== n.id)]; paintBell(); ring(); if (open) { fresh.add(n.id); paintList(); } };
  const onRefresh = () => { load().then(ring); };
  socket.on('notification', onNew);
  socket.on('notification:refresh', onRefresh);
  every(60000, () => { if (open) paintList(); });
  onLeave(() => {
    socket.off('notification', onNew); socket.off('notification:refresh', onRefresh);
    document.removeEventListener('click', outside);
  });

  load();
  return { refresh: load };
}
