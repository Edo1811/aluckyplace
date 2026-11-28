// The AURA update's light: one canvas behind the page that draws a player's
// aura as soft turning rays, drifting haze, dust (gold rising when rich, ash
// falling when broke) and sparks. Everything is drawn on canvas on purpose:
// stacking big CSS masks/filters crashed Safari on smaller iPhones.
//
// Usage:
//   const scene = createAuraScene(app, {
//     anchor: () => element the light is centred on (or null),
//     look:   () => auraLight(equipped)  // { rgb, power, prism, flicker }
//     mood:   () => ({ warm: 0..1, lit: 0..1.15 }),
//   });
//   scene.flare(); scene.dip(); scene.burst(x, y, n, rgb);
// It stops itself when the page is left (onLeave).

import { onLeave } from './core.js';

const lerp = (a, b, t) => a + (b - a) * t;
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const hsl = (hDeg, sat, lig) => { const f = (n) => { const k = (n + hDeg / 30) % 12, a = sat * Math.min(lig, 1 - lig); return 255 * (lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))); }; return [f(0), f(8), f(4)]; };
const ASH = [150, 152, 162];

let styled = false;
function injectStyle() {
  if (styled) return; styled = true;
  const st = document.createElement('style');
  st.textContent = `.app.aura{isolation:isolate;background:#050505}
.aura-scene{position:fixed;inset:0;width:100%;height:100%;pointer-events:none;z-index:-1}
.aura-cold{position:fixed;inset:0;pointer-events:none;z-index:-1;background:radial-gradient(120% 60% at 50% 0%,rgba(80,100,140,.14),transparent 70%),rgba(3,5,12,.4);opacity:0;transition:opacity 1.6s ease}
.aura-vign{position:fixed;inset:0;pointer-events:none;z-index:-1;background:radial-gradient(120% 85% at 50% 35%,transparent 50%,rgba(0,0,0,.78))}`;
  document.head.appendChild(st);
}

class Scene {
  constructor(canvas) {
    this.cv = canvas; this.ctx = canvas.getContext('2d'); this.dust = []; this.things = [];
    for (let i = 0; i < 70; i++) this.dust.push({ x: Math.random(), y: Math.random(), z: rand(.3, 1), tw: rand(0, 6.28) });
    this.rgb = [16, 185, 129]; this.lit = .6; this.warm = .8; this.flareT = 9; this.dipT = 9; this.spin = 0;
    // rays + haze are drawn soft-edged on a half-size canvas and stretched up: that's the diffusion
    this.low = document.createElement('canvas'); this.lctx = this.low.getContext('2d');
    // slow clouds of haze drifting through your light
    this.haze = Array.from({ length: 7 }, (_, i) => ({ a: i / 7 * 6.283 + rand(-.4, .4), d: rand(.08, .4), s: rand(.22, .42), sp: rand(.03, .07) * (Math.random() < .5 ? -1 : 1), ph: rand(0, 6.28) }));
    this.onResize = () => this.resize(); this.resize(); window.addEventListener('resize', this.onResize);
  }
  resize() {
    const dpr = Math.min(1.5, devicePixelRatio || 1); this.w = innerWidth; this.h = innerHeight;
    this.cv.width = Math.round(this.w * dpr); this.cv.height = Math.round(this.h * dpr); this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.low.width = Math.ceil(this.w / 2); this.low.height = Math.ceil(this.h / 2); this.lctx.setTransform(.5, 0, 0, .5, 0, 0);
  }
  flare() { this.flareT = 0; }
  dip() { this.dipT = 0; }
  burst(x, y, n, rgb, spread = 1) {
    for (let i = 0; i < n; i++) {
      const a = rand(0, 6.283), sp = rand(60, 330) * spread;
      this.things.push({ x: x + rand(-80, 80), y: y + rand(-10, 10), vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 120, life: rand(.7, 1.5), age: 0, size: rand(1, 2.6), rgb });
    }
  }
  draw(dt, time, look, target, cx, cy) {
    const { ctx, w, h } = this;
    // ease toward the target mood instead of snapping
    const k = Math.min(1, dt * 1.4);
    this.lit = lerp(this.lit, target.lit, k); this.warm = lerp(this.warm, target.warm, k);
    let goal = look.rgb;
    if (look.prism) { const hue = (time * .05) % 360; goal = hsl(hue, .85, .7); }
    this.rgb = this.rgb.map((c, i) => lerp(c, goal[i], look.prism ? .2 : k));
    this.flareT += dt; this.dipT += dt; this.spin += dt * .07;

    let power = this.lit * (1 + .07 * Math.sin(time * .00114));                 // slow breathing
    if (look.flicker && Math.random() < .04) power *= .8;                        // phoenix flicker
    if (this.flareT < 1.4) power *= 1 + 1.5 * Math.exp(-this.flareT * 3) * Math.min(1, this.flareT * 12);
    if (this.dipT < 1) power *= 1 - .55 * Math.sin(Math.PI * this.dipT);
    const [r, g, b] = this.rgb.map(Math.round), R = Math.max(w, h) * .85;

    ctx.clearRect(0, 0, w, h);
    const lc = this.lctx;
    lc.clearRect(0, 0, w, h);
    lc.globalCompositeOperation = 'lighter';
    // rays: two fans turning in opposite directions. Each ray is a soft stripe in a conic
    // gradient (fades in, peaks, fades out sideways), so there are no hard edges to pixelate.
    if (lc.createConicGradient) {
      for (const [dir, count, width, alpha] of [[1, 32, .45, .24], [-1, 24, .35, .14]]) {
        const cg = lc.createConicGradient(this.spin * dir, cx, cy), step = 1 / count;
        for (let i = 0; i < count; i++) {
          const a0 = i * step, mid = a0 + step * width / 2, a1 = a0 + step * width;
          cg.addColorStop(a0, `rgba(${r},${g},${b},0)`);
          cg.addColorStop(mid, `rgba(${r},${g},${b},${alpha * power})`);
          cg.addColorStop(a1, `rgba(${r},${g},${b},0)`);
        }
        lc.fillStyle = cg; lc.fillRect(0, 0, w, h);
      }
    } else {   // very old browsers: plain triangles
      lc.fillStyle = `rgba(${r},${g},${b},${.2 * power})`; lc.beginPath();
      for (let i = 0; i < 32; i++) { const a = (i / 32) * 6.283 + this.spin; lc.moveTo(cx, cy); lc.lineTo(cx + Math.cos(a) * R, cy + Math.sin(a) * R); lc.lineTo(cx + Math.cos(a + .05) * R, cy + Math.sin(a + .05) * R); }
      lc.fill();
    }
    // fade the rays out with distance from you
    lc.globalCompositeOperation = 'destination-in';
    const fade = lc.createRadialGradient(cx, cy, 0, cx, cy, R * .62);
    fade.addColorStop(0, 'rgba(0,0,0,1)'); fade.addColorStop(.5, 'rgba(0,0,0,.35)'); fade.addColorStop(1, 'rgba(0,0,0,0)');
    lc.fillStyle = fade; lc.fillRect(0, 0, w, h);
    lc.globalCompositeOperation = 'lighter';
    // haze: big soft clouds slowly orbiting through the light, tinted a bit lighter than your aura
    const [hr, hg, hb] = [r, g, b].map((c) => Math.round(lerp(c, 255, .25))), base = Math.min(w, 620);
    for (const c of this.haze) {
      const ang = c.a + time * .0001 * c.sp * 10, wob = Math.sin(time * .0003 + c.ph);
      const x = cx + Math.cos(ang) * base * (c.d + .05 * wob), y = cy + Math.sin(ang) * base * (c.d + .05 * wob) * .8;
      const rad = base * c.s * (1 + .12 * wob), al = .07 * power * (.7 + .3 * Math.sin(time * .0005 + c.ph));
      const hz = lc.createRadialGradient(x, y, 0, x, y, rad);
      hz.addColorStop(0, `rgba(${hr},${hg},${hb},${al})`); hz.addColorStop(1, `rgba(${hr},${hg},${hb},0)`);
      lc.fillStyle = hz; lc.fillRect(x - rad, y - rad, rad * 2, rad * 2);
    }
    lc.globalCompositeOperation = 'source-over';
    ctx.globalCompositeOperation = 'lighter';
    ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(this.low, 0, 0, this.low.width * 2, this.low.height * 2);
    // the core glow behind you
    const core = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * .5);
    core.addColorStop(0, `rgba(${r},${g},${b},${Math.min(1, .6 * power)})`);
    core.addColorStop(.28, `rgba(${r},${g},${b},${.2 * power})`);
    core.addColorStop(.62, `rgba(${r},${g},${b},${.05 * power})`);
    core.addColorStop(1, `rgba(${r},${g},${b},0)`);
    ctx.fillStyle = core; ctx.fillRect(0, 0, w, h);
    // a little gold underneath when you're rich
    if (this.warm > .3) {
      const gold = ctx.createRadialGradient(cx, cy, 0, cx, cy, R * .4);
      gold.addColorStop(0, `rgba(212,175,55,${.14 * this.warm * this.warm})`); gold.addColorStop(1, 'rgba(212,175,55,0)');
      ctx.fillStyle = gold; ctx.fillRect(0, 0, w, h);
    }

    // dust: rises and glints when you're rich, ash falls when you're broke
    const col = [r, g, b].map((c, i) => Math.round(lerp(ASH[i], lerp(c, 255, .35), this.warm)));
    const visible = Math.floor(lerp(25, this.dust.length, this.warm)), vy = lerp(.028, -.016, this.warm);
    for (let i = 0; i < visible; i++) {
      const p = this.dust[i];
      p.y += vy * p.z * dt; p.x += Math.sin(time * .0004 + p.tw) * .0001 * p.z * this.warm;
      if (p.y < -.02) { p.y = 1.02; p.x = Math.random(); } if (p.y > 1.02) { p.y = -.02; p.x = Math.random(); }
      const px = p.x * w, py = p.y * h, near = clamp(1 - Math.hypot(px - cx, py - cy) / (Math.min(w, 700) * .75), 0, 1);
      const tw = this.warm > .4 ? .3 + .7 * Math.abs(Math.sin(time * .0015 + p.tw)) : .5;
      ctx.fillStyle = `rgba(${col[0]},${col[1]},${col[2]},${(.05 + (.18 + .55 * near) * this.warm) * tw * p.z})`;
      ctx.beginPath(); ctx.arc(px, py, lerp(1, 1.8, this.warm) * p.z * (1 + near * .5), 0, 6.283); ctx.fill();
    }

    // sparks
    for (let i = this.things.length - 1; i >= 0; i--) {
      const p = this.things[i]; p.age += dt; const t = p.age / p.life;
      if (t >= 1) { this.things.splice(i, 1); continue; }
      p.vy += 260 * dt; p.vx *= .98; p.x += p.vx * dt; p.y += p.vy * dt;
      const [sr, sg, sb] = p.rgb.map((c) => Math.round(lerp(255, c, t)));
      ctx.fillStyle = `rgba(${sr},${sg},${sb},${1 - t})`; ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, 6.283); ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  }
}

export function createAuraScene(app, { anchor, look, mood }) {
  injectStyle();
  app.classList.add('aura');
  const cold = document.createElement('div'); cold.className = 'aura-cold';
  const cv = document.createElement('canvas'); cv.className = 'aura-scene';
  const vign = document.createElement('div'); vign.className = 'aura-vign';
  app.prepend(vign); app.prepend(cv); app.prepend(cold);
  const scene = new Scene(cv);
  let last = performance.now(), raf = 0, alive = true;

  const frame = (now) => {
    if (!alive) return;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (!document.hidden) {
      const el = anchor && anchor();
      const r = el ? el.getBoundingClientRect() : null;
      const cx = r ? r.left + r.width / 2 : innerWidth / 2, cy = r ? r.top + r.height / 2 : innerHeight * 0.3;
      const m = mood(), L = look();
      cold.style.opacity = (1 - clamp(m.warm, 0, 1)).toFixed(3);
      scene.draw(dt, now, L, m, cx, cy);
    }
    raf = requestAnimationFrame(frame);
  };
  raf = requestAnimationFrame(frame);

  const stop = () => {
    alive = false; cancelAnimationFrame(raf);
    window.removeEventListener('resize', scene.onResize);
    cv.remove(); cold.remove(); vign.remove();
    app.classList.remove('aura');
  };
  onLeave(stop);
  return {
    flare: () => scene.flare(),
    dip: () => scene.dip(),
    burst: (x, y, n, rgb, spread) => scene.burst(x, y, n, rgb, spread),
    stop,
  };
}
