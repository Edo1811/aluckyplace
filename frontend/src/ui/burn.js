// "Burning money": the animation that plays when CC is converted into A.
// A fan of bills burns from the bottom up, embers fly, smoke drifts across the
// screen. Its canvas only exists for the ~2.6s the animation runs.
const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const fmt = (n) => Math.round(Number(n) || 0).toLocaleString('en-US');

const CSS = `
.burnfx{position:fixed;inset:0;z-index:90;pointer-events:none}
.burnfx canvas{position:absolute;inset:0;width:100%;height:100%}
.burnfx .glow{position:absolute;left:50%;top:46%;width:420px;height:420px;margin:-210px;border-radius:50%;background:radial-gradient(circle,rgba(255,110,0,.35),transparent 65%);animation:burnGlow .5s ease-in-out infinite alternate}
@keyframes burnGlow{to{transform:scale(1.12);opacity:.7}}
.burnfx .bw{position:absolute;left:50%;top:46%;width:156px;height:72px;margin:-36px 0 0 -78px;transform:rotate(var(--r)) translate(var(--x),var(--y))}
.burnfx .bill{position:absolute;inset:0;border-radius:6px;display:flex;align-items:center;justify-content:space-between;padding:0 13px;font-family:'Cinzel','Playfair Display',serif;font-weight:800;color:#efe2b0;font-size:14px;background:repeating-linear-gradient(45deg,rgba(255,255,255,.03) 0 2px,transparent 2px 6px),linear-gradient(135deg,#1e3b2a,#3d6d4e 50%,#1e3b2a);border:1px solid rgba(212,175,55,.55);box-shadow:0 10px 26px rgba(0,0,0,.6);animation:billBurn 1.9s var(--dl) ease-in forwards}
.burnfx .bc{width:34px;height:34px;border-radius:50%;border:1px solid rgba(212,175,55,.5);display:grid;place-items:center;font-size:12px}
@keyframes billBurn{0%{clip-path:inset(0 0 0 0);filter:none}25%{filter:sepia(.5) brightness(1.15)}100%{clip-path:inset(0 0 100% 0);filter:sepia(1) brightness(.2) saturate(2.5)}}
.burnfx .edge{position:absolute;left:-6px;right:-6px;height:12px;bottom:-6px;border-radius:50%;background:radial-gradient(ellipse at center,#fff6c0 0,#ff9a00 38%,rgba(255,50,0,0) 72%);animation:edgeUp 1.9s var(--dl) ease-in forwards}
@keyframes edgeUp{0%{bottom:-6px;opacity:1}94%{opacity:1}100%{bottom:calc(100% - 6px);opacity:0}}
.burnfx .to{position:absolute;left:0;right:0;top:calc(46% + 70px);text-align:center;font-family:'Playfair Display',Georgia,serif;opacity:0;animation:burnTo 2.6s ease forwards}
.burnfx .to b{display:block;font-size:30px;color:#f6d77c;text-shadow:0 0 18px rgba(212,175,55,.7)}
.burnfx .to span{font-size:13px;color:rgba(255,220,190,.7)}
@keyframes burnTo{0%,45%{opacity:0;transform:translateY(10px)}60%,85%{opacity:1;transform:none}100%{opacity:0}}
@media (prefers-reduced-motion: reduce){.burnfx{display:none}}`;

/** Plays the burn. Resolves when it's done. */
export function burnBills(ccAmount, aGained) {
  if (!document.getElementById('burnfx-css')) {
    const st = document.createElement('style'); st.id = 'burnfx-css'; st.textContent = CSS; document.head.appendChild(st);
  }
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return Promise.resolve();
  const root = document.createElement('div'); root.className = 'burnfx';
  const n = clamp(3 + Math.floor(Math.log10(Math.max(ccAmount, 1000) / 1000)) * 2, 3, 9);
  const denom = fmt(Math.max(100, Math.round(ccAmount / n / 100) * 100));
  let html = '<canvas></canvas><div class="glow"></div>';
  for (let i = 0; i < n; i++) {
    const mid = (n - 1) / 2;
    html += `<div class="bw" style="--r:${(i - mid) * 8}deg;--x:${(i - mid) * 10}px;--y:${Math.abs(i - mid) * 6}px;--dl:${i * 0.09}s">
      <div class="bill"><span class="bc">CC</span><span>${denom}</span></div><div class="edge"></div></div>`;
  }
  html += `<div class="to"><b>+${fmt(aGained)} A</b><span>${fmt(ccAmount)} CC burned</span></div>`;
  root.innerHTML = html;
  document.body.appendChild(root);

  const cv = root.querySelector('canvas'), ctx = cv.getContext('2d');
  const dpr = Math.min(1.5, devicePixelRatio || 1), W = innerWidth, H = innerHeight;
  cv.width = W * dpr; cv.height = H * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const things = [], bills = [...root.querySelectorAll('.bw')], t0 = performance.now();
  const ember = (x, y) => things.push({ k: 'e', x, y, vx: rand(-30, 30), vy: rand(-170, -60), life: rand(0.7, 1.5), age: 0, size: rand(1, 2.6) });
  const smoke = (x, y) => things.push({ k: 's', x: x + rand(-30, 30), y, vx: rand(-14, 14), vy: rand(-46, -18), life: rand(2.2, 3.4), age: -rand(0, 0.4), size: rand(40, 90) });

  return new Promise((resolve) => {
    let last = t0, smoked = false;
    const tick = (now) => {
      const dt = Math.min(0.05, (now - last) / 1000), el = (now - t0) / 1000; last = now;
      if (el < 2) bills.forEach((b, i) => {
        const k = clamp((el - i * 0.09) / 1.9, 0, 1); if (k <= 0 || k >= 1) return;
        const r = b.getBoundingClientRect(); ember(rand(r.left, r.right), lerp(r.bottom, r.top, k)); ember(rand(r.left, r.right), lerp(r.bottom, r.top, k));
      });
      if (el > 1.9 && !smoked) {
        smoked = true; bills.forEach((b) => b.remove());
        for (let i = 0; i < 14; i++) smoke(rand(0, W), rand(H * 0.45, H * 0.9));
        for (let i = 0; i < 6; i++) smoke(W / 2, H * 0.46);
      }
      ctx.clearRect(0, 0, W, H);
      for (let i = things.length - 1; i >= 0; i--) {
        const p = things[i]; p.age += dt; if (p.age < 0) continue;
        const t = p.age / p.life; if (t >= 1) { things.splice(i, 1); continue; }
        p.x += p.vx * dt; p.y += p.vy * dt;
        if (p.k === 'e') {
          ctx.globalCompositeOperation = 'lighter';
          ctx.fillStyle = `rgba(255,${Math.round(lerp(210, 70, t))},30,${1 - t})`;
          ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, 6.283); ctx.fill();
          ctx.globalCompositeOperation = 'source-over';
        } else {
          const r = p.size * (1 + t * 1.8), a = 0.2 * Math.sin(Math.PI * t);
          const g = ctx.createRadialGradient(p.x, p.y, 0, p.x, p.y, r);
          g.addColorStop(0, `rgba(70,64,60,${a})`); g.addColorStop(1, 'rgba(70,64,60,0)');
          ctx.fillStyle = g; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 6.283); ctx.fill();
        }
      }
      if (el < 3.6) requestAnimationFrame(tick); else { root.remove(); resolve(); }
    };
    requestAnimationFrame(tick);
  });
}
