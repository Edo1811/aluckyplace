// Custom emoji — hand-drawn SVG stickers for every custom_emoji pack.
// A pack's preview_key maps to one or more glyphs; a guild-chat sticker is
// { key: preview_key, i: glyph index, rarity }. Motion scales with rarity:
//   Common still · Rare bob · Epic glow + per-emoji motion
//   Legendary + shine sweep · Exotic + orbiting particles and hue-cycling glow
// Everything is namespaced `cem` so it can't collide with page styles.

const O = '#140d06';
const ln = (w = 2.2) => `stroke="${O}" stroke-width="${w}" stroke-linejoin="round" stroke-linecap="round"`;
const stopsOf = (stops) => stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('');
const lg = (id, x1, y1, x2, y2, stops, extra = '') => `<linearGradient id="${id}" x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" ${extra}>${stopsOf(stops)}</linearGradient>`;
const rg = (id, stops) => `<radialGradient id="${id}">${stopsOf(stops)}</radialGradient>`;
const star4 = (x, y, r) => `M${x} ${y - r}Q${x} ${y} ${x + r} ${y}Q${x} ${y} ${x} ${y + r}Q${x} ${y} ${x - r} ${y}Q${x} ${y} ${x} ${y - r}Z`;

// ── art: each returns [defs, body] in a 64×64 box ───────────────────────────
const skullDefs = (u) => lg(`s${u}`, 0, 0, 0, 1, [[0, '#fafaf9'], [1, '#c8c2bc']]);
const skullBody = (u) => `
  <path d="M32 8C18 8 10 18 10 30c0 8 4 12 8 14v8c0 2.5 1.5 4 4 4h20c2.5 0 4-1.5 4-4v-8c4-2 8-6 8-14C54 18 46 8 32 8Z" fill="url(#s${u})" ${ln()}/>
  <ellipse cx="23" cy="31" rx="6" ry="6.8" fill="#1c1917"/><ellipse cx="41" cy="31" rx="6" ry="6.8" fill="#1c1917"/>
  <circle class="cem-eye" cx="23" cy="31" r="2.3" fill="#ef4444"/><circle class="cem-eye" cx="41" cy="31" r="2.3" fill="#ef4444"/>
  <path d="M32 37l-3.2 6.5h6.4Z" fill="#1c1917" stroke="#1c1917" stroke-linejoin="round"/>
  <path d="M26 47.5V56M32 47.5V56M38 47.5V56" stroke="#57534e" stroke-width="1.6" stroke-linecap="round"/>
  <path d="M17 22c2-6 7-9.5 13-10" stroke="#fff" stroke-width="2.2" fill="none" opacity=".75" stroke-linecap="round"/>`;

const bone = (x1, y1, x2, y2) => {
  const L = Math.hypot(x2 - x1, y2 - y1), px = -(y2 - y1) / L * 3.2, py = (x2 - x1) / L * 3.2;
  const k = [[x1 + px, y1 + py], [x1 - px, y1 - py], [x2 + px, y2 + py], [x2 - px, y2 - py]];
  return `<path d="M${x1} ${y1}L${x2} ${y2}" stroke="${O}" stroke-width="8.6" stroke-linecap="round"/>${k.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4.7" fill="${O}"/>`).join('')}
    <path d="M${x1} ${y1}L${x2} ${y2}" stroke="#e7e5e4" stroke-width="5.2" stroke-linecap="round"/>${k.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="3.5" fill="#f5f5f4"/>`).join('')}`;
};

const flame = (p) => (u) => [
  lg(`o${u}`, 0, 1, 0, 0, [[0, p[0]], [1, p[1]]]) + lg(`i${u}`, 0, 1, 0, 0, [[0, p[2]], [1, p[3]]]),
  `<g class="cem-flick"><path d="M32 4c4 10 16 16 16 32 0 12-8 22-16 22s-16-10-16-22c0-8 4-14 8-18 0 8 3 12 6 12-2-8-2-18 2-26Z" fill="url(#o${u})" ${ln()}/>
   <path d="M32 27c3 6 9 10 9 18 0 6.5-4 10-9 10s-9-3.5-9-9c0-5 3-8 5-10 0 4 2 6 3.5 6-1.5-5-1.5-10 .5-15Z" fill="url(#i${u})"/>
   <path d="M21 30c-2 4-2.5 9-1 13" stroke="#fff" stroke-width="2" fill="none" opacity=".45" stroke-linecap="round"/></g>`];

const sparkles = (p) => (u) => [
  lg(`k${u}`, 0, 0, 0, 1, [[0, p[0]], [.5, p[1]], [1, p[2]]]),
  `<path class="cem-tw" d="${star4(27, 36, 19)}" fill="url(#k${u})" ${ln(1.8)}/>
   <path class="cem-tw" style="animation-delay:-.55s" d="${star4(48, 15, 10)}" fill="url(#k${u})" ${ln(1.6)}/>
   <path class="cem-tw" style="animation-delay:-1.1s" d="${star4(50, 49, 7)}" fill="url(#k${u})" ${ln(1.4)}/>`];

const reel = (x, d) => {
  const sym = [[20, '★'], [37, '7'], [54, '★'], [71, '7'], [88, '★'], [105, '7']];
  return `<g class="cem-reel" style="animation-delay:${d}s">${sym.map(([y, s]) => `<text x="${x}" y="${y}" text-anchor="middle" font-family="Georgia,serif" font-weight="900" font-size="${s === '7' ? 14 : 11}" fill="${s === '7' ? '#dc2626' : '#d97706'}">${s}</text>`).join('')}</g>`;
};

const LEAF = 'M0 0C-3-5-14-7-14-15c0-6 8-8 14-1.5C6-23 14-21 14-15 14-7 3-5 0 0Z';
const P5 = (() => {
  const pts = [];
  for (let i = 0; i < 10; i++) {
    const r = i % 2 ? 5.2 : 12.5, a = (-90 + i * 36) * Math.PI / 180;
    pts.push(`${(42 + r * Math.cos(a)).toFixed(2)} ${(22 + r * Math.sin(a)).toFixed(2)}`);
  }
  return 'M' + pts.join('L') + 'Z';
})();

const ART = {
  slot: (u) => [
    lg(`b${u}`, 0, 0, 0, 1, [[0, '#f87171'], [1, '#991b1b']]) + lg(`g${u}`, 0, 0, 0, 1, [[0, '#fef3c7'], [1, '#d97706']]) +
    `<clipPath id="w${u}"><rect x="15" y="24" width="28" height="17" rx="3"/></clipPath>`,
    `<path d="M48 34h6V16" fill="none" stroke="${O}" stroke-width="5.6" stroke-linecap="round" stroke-linejoin="round"/>
     <path d="M48 34h6V16" fill="none" stroke="#cbd5e1" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/>
     <circle cx="54" cy="13" r="4.6" fill="#ef4444" ${ln()}/><circle cx="52.6" cy="11.6" r="1.4" fill="#fff" opacity=".7"/>
     <path d="M12 19Q12 8 29 8T46 19Z" fill="url(#g${u})" ${ln()}/>
     ${[[19, 16], [23.5, 12.2], [29, 10.8], [34.5, 12.2], [39, 16]].map(([x, y], i) => `<circle class="cem-blink" style="animation-delay:${i % 2 ? -.5 : 0}s" cx="${x}" cy="${y}" r="1.5" fill="#fffbeb"/>`).join('')}
     <rect x="10" y="18" width="38" height="38" rx="7" fill="url(#b${u})" ${ln()}/>
     <rect x="15" y="24" width="28" height="17" rx="3" fill="#fffaf0"/>
     <g clip-path="url(#w${u})">${reel(19.7, 0)}${reel(29, .15)}${reel(38.3, .3)}</g>
     <path d="M24.3 24v17M33.7 24v17" stroke="#e7d8c0" stroke-width="1"/>
     <rect x="15" y="24" width="28" height="17" rx="3" fill="none" ${ln(2)}/>
     <rect x="16" y="46" width="26" height="5" rx="2.5" fill="#450a0a"/>
     <path d="M13.5 25v24" stroke="#fff" stroke-width="2" opacity=".35" stroke-linecap="round"/>`],

  clover: (u) => [
    lg(`l${u}`, 0, 1, 0, 0, [[0, '#15803d'], [1, '#4ade80']]),
    `<g class="cem-sway"><path d="M33 33c2 9 5 17 11 25" fill="none" stroke="${O}" stroke-width="6.2" stroke-linecap="round"/>
     <path d="M33 33c2 9 5 17 11 25" fill="none" stroke="#16a34a" stroke-width="3" stroke-linecap="round"/>
     ${[45, 135, 225, 315].map((a) => `<g transform="rotate(${a} 31 30) translate(31 30)"><path d="${LEAF}" fill="url(#l${u})" ${ln()}/><path d="M0-2.5V-13" stroke="#dcfce7" stroke-width="1.4" stroke-linecap="round" opacity=".7"/></g>`).join('')}
     <circle cx="31" cy="30" r="2.6" fill="#166534"/></g>`],

  dice: () => ['',
    `<g class="cem-roll"><polygon points="32,8 54,19 32,30 10,19" fill="#fff" ${ln()}/>
     <polygon points="10,19 32,30 32,56 10,44" fill="#e7e5e4" ${ln()}/>
     <polygon points="32,30 54,19 54,44 32,56" fill="#c4bfba" ${ln()}/>
     <ellipse cx="32" cy="19" rx="4.4" ry="2.4" fill="#dc2626"/>
     ${[[15.5, 28], [21, 37], [26.5, 46]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="2.1" ry="3" transform="rotate(-28 ${x} ${y})" fill="#dc2626"/>`).join('')}
     ${[[38.6, 34.2], [47.4, 39.8]].map(([x, y]) => `<ellipse cx="${x}" cy="${y}" rx="2.1" ry="3" transform="rotate(28 ${x} ${y})" fill="#b91c1c"/>`).join('')}
     <path d="M17 18.5 31 11.5" stroke="#fff" stroke-width="1.6" opacity=".9" stroke-linecap="round"/></g>`],

  joker: (u) => [
    lg(`c${u}`, 0, 0, 0, 1, [[0, '#ffffff'], [1, '#e7e5e4']]),
    `<g transform="rotate(-8 32 32)"><rect x="13" y="5" width="38" height="54" rx="5" fill="url(#c${u})" ${ln()}/>
     <text x="18.5" y="15.5" text-anchor="middle" font-size="9" font-weight="900" fill="#7c3aed" font-family="Georgia,serif">J</text>
     <text x="45.5" y="48.5" text-anchor="middle" font-size="9" font-weight="900" fill="#7c3aed" font-family="Georgia,serif" transform="rotate(180 45.5 45.5)">J</text>
     <path d="M21 38c-1-8-4-13-9-17 7-1 13 3 16 10l-1 7Z" fill="#7c3aed" ${ln(1.8)}/>
     <path d="M43 38c1-8 4-13 9-17-7-1-13 3-16 10l1 7Z" fill="#10b981" ${ln(1.8)}/>
     <path d="M27 38l1-7c1-9 3-15 4-20 1 5 3 11 4 20l1 7Z" fill="#ef4444" ${ln(1.8)}/>
     <rect x="20" y="36" width="24" height="5" rx="2" fill="#fbbf24" ${ln(1.6)}/>
     ${[[12, 21], [32, 11], [52, 21]].map(([x, y]) => `<circle class="cem-jingle" cx="${x}" cy="${y}" r="2.8" fill="#facc15" ${ln(1.4)}/>`).join('')}
     <circle cx="32" cy="47.5" r="7" fill="#fff7ed" ${ln(1.6)}/>
     <circle cx="29.5" cy="46.3" r="1" fill="${O}"/><circle cx="34.5" cy="46.3" r="1" fill="${O}"/>
     <path d="M28.6 49.4q3.4 3.6 6.8 0" stroke="${O}" stroke-width="1.4" fill="none" stroke-linecap="round"/>
     <circle cx="27.6" cy="49.2" r="1.3" fill="#fb7185" opacity=".6"/><circle cx="36.4" cy="49.2" r="1.3" fill="#fb7185" opacity=".6"/></g>`],

  skull: (u) => [skullDefs(u), skullBody(u)],

  crossbones: (u) => [skullDefs(u),
    `${bone(12, 36, 52, 56)}${bone(52, 36, 12, 56)}<g transform="translate(13 1) scale(.6)">${skullBody(u)}</g>`],

  fire: flame(['#dc2626', '#fb923c', '#f59e0b', '#fef08a']),
  dragonfire: flame(['#065f46', '#34d399', '#6ee7b7', '#f0fdf4']),

  volcano: (u) => [
    lg(`v${u}`, 0, 0, 0, 1, [[0, '#92400e'], [1, '#3b1d0a']]) + lg(`a${u}`, 0, 0, 0, 1, [[0, '#fde047'], [1, '#ea580c']]),
    `<circle class="cem-blob" cx="32" cy="14" r="5" fill="#fb923c" ${ln(1.8)}/>
     <circle class="cem-blob" style="animation-delay:-.6s" cx="24" cy="8" r="3" fill="#fde047" ${ln(1.6)}/>
     <circle class="cem-blob" style="animation-delay:-1.2s" cx="41" cy="7" r="3.5" fill="#f97316" ${ln(1.6)}/>
     <path d="M5 57 21 24c2-4 6-4 8-1h6c2-3 6-3 8 1l16 33Z" fill="url(#v${u})" ${ln()}/>
     <path d="M27 23c2 7-3 13-1 21 1 5 6.5 5 6.5-1 0-7 3.5-12 4.5-20Z" fill="url(#a${u})" ${ln(1.8)}/>
     <path d="M20 27 11 46M44 27l5 11" stroke="#d97706" stroke-width="2" opacity=".45" stroke-linecap="round"/>`],

  gem: () => ['',
    `<polygon points="22,10 42,10 38,22 26,22" fill="#a5f3fc" ${ln(1.2)}/>
     <polygon points="14,22 22,10 26,22" fill="#67e8f9" ${ln(1.2)}/>
     <polygon points="42,10 50,22 38,22" fill="#22d3ee" ${ln(1.2)}/>
     <polygon points="14,22 26,22 32,56" fill="#0891b2" ${ln(1.2)}/>
     <polygon points="26,22 38,22 32,56" fill="#06b6d4" ${ln(1.2)}/>
     <polygon points="38,22 50,22 32,56" fill="#0e7490" ${ln(1.2)}/>
     <polygon points="14,22 22,10 42,10 50,22 32,56" fill="none" ${ln()}/>
     <path d="M19 24 30 49" stroke="#fff" stroke-width="1.6" opacity=".5" stroke-linecap="round"/>
     <path class="cem-tw" d="${star4(25, 14.5, 4.5)}" fill="#fff"/>`],

  sparkIce: sparkles(['#ffffff', '#a5f3fc', '#22d3ee']),
  sparkGold: sparkles(['#fff7cc', '#facc15', '#d97706']),
  sparkFire: sparkles(['#fff1c2', '#fb923c', '#e11d48']),

  crown: (u) => [
    lg(`g${u}`, 0, 0, 0, 1, [[0, '#fef3c7'], [.5, '#fbbf24'], [1, '#b45309']]),
    `<path d="M12 46 8 19l14 12 10-19 10 19 14-12-4 27Z" fill="url(#g${u})" ${ln()}/>
     <rect x="11" y="43" width="42" height="11" rx="2.5" fill="url(#g${u})" ${ln()}/>
     <circle cx="8" cy="18" r="3.4" fill="#fde68a" ${ln(1.8)}/><circle cx="32" cy="11" r="3.8" fill="#fde68a" ${ln(1.8)}/><circle cx="56" cy="18" r="3.4" fill="#fde68a" ${ln(1.8)}/>
     <ellipse cx="22" cy="48.5" rx="3" ry="3.2" fill="#ef4444" ${ln(1.3)}/><ellipse cx="32" cy="48.5" rx="3.4" ry="3.4" fill="#3b82f6" ${ln(1.3)}/><ellipse cx="42" cy="48.5" rx="3" ry="3.2" fill="#10b981" ${ln(1.3)}/>
     <path d="M15 41 12.5 25M32 18v6" stroke="#fff" stroke-width="2" opacity=".6" stroke-linecap="round"/>
     <path class="cem-tw" d="${star4(44, 37, 3.2)}" fill="#fff"/>`],

  bolt: (u) => [
    lg(`y${u}`, 0, 0, 0, 1, [[0, '#fef9c3'], [1, '#eab308']]),
    `<g class="cem-zap"><path d="M37 4 14 36h15l-6 24 27-35H34l7-21Z" fill="url(#y${u})" ${ln()}/>
     <path d="M35.5 9 20 31" stroke="#fff" stroke-width="2" opacity=".7" stroke-linecap="round"/></g>`],

  storm: (u) => [
    lg(`d${u}`, 0, 0, 0, 1, [[0, '#94a3b8'], [1, '#334155']]) + lg(`y${u}`, 0, 0, 0, 1, [[0, '#fef9c3'], [1, '#eab308']]),
    `<path class="cem-zap" d="m34 30-10 17h7l-5 14 15-19h-7.5l4.5-12Z" fill="url(#y${u})" ${ln(1.8)}/>
     <path d="M16 38c-8.5 0-10.5-11-3-14 0-9.5 11.5-12.5 16.5-6.5 4-8.5 18.5-7.5 19.5 4 8.5 0 10 13.5 1.5 16.5Z" fill="url(#d${u})" ${ln()}/>
     <path d="M14 26c1-7 8-10 13-7M33 17c2-3 6-4 9-3" stroke="#fff" stroke-width="2" fill="none" opacity=".45" stroke-linecap="round"/>`],

  dragon: (u) => [
    lg(`h${u}`, 0, 0, 0, 1, [[0, '#4ade80'], [1, '#15803d']]) + lg(`n${u}`, 0, 0, 0, 1, [[0, '#fef3c7'], [1, '#d97706']]),
    `<path d="M20 24C16 18 12 12 8 6c7 3 13 8 18 15Z" fill="url(#n${u})" ${ln(1.8)}/>
     <path d="M28 21c-1-6-1-12 1-18 3 6 5 12 6 18Z" fill="url(#n${u})" ${ln(1.8)}/>
     <path d="M12 30 4 27l7 9-8 2 9 4Z" fill="#16a34a" ${ln(1.8)}/>
     <path d="M10 40c-1-11 7-19 19-19.5L43 22c7 1 14 5 14 11 0 4-3.5 6-8 6h-8c-2.5 5.5-9 9.5-17 9.5-8 0-13.5-2.5-14-8.5Z" fill="url(#h${u})" ${ln()}/>
     <path d="M16 30c3-5 8-7 13-7.5" stroke="#fff" stroke-width="2" fill="none" opacity=".45" stroke-linecap="round"/>
     <path d="M18 33q2-2 4 0M22 38q2-2 4 0M15 39q2-2 4 0" stroke="#14532d" stroke-width="1.2" fill="none" opacity=".55" stroke-linecap="round"/>
     <path d="M41 39c4-2.5 10-3 14-3.5" stroke="${O}" stroke-width="1.8" fill="none" stroke-linecap="round"/>
     <path d="M44 38l1.5 3 1.5-3.3ZM49.5 37.2l1.3 2.8 1.2-3Z" fill="#fff" stroke="${O}" stroke-width=".9" stroke-linejoin="round"/>
     <path d="M30 24.5c4-2 9-1.5 12 .5" stroke="${O}" stroke-width="2" fill="none" stroke-linecap="round"/>
     <ellipse cx="36.5" cy="29" rx="3.6" ry="3.2" fill="#fde047" ${ln(1.4)}/>
     <ellipse class="cem-lid" cx="36.8" cy="29" rx=".95" ry="2.6" fill="#111"/>
     <ellipse cx="52" cy="30" rx="1.3" ry=".9" fill="#14532d"/>
     <path class="cem-whisk" d="M53 36c5 4 7 10 2 16" stroke="#fbbf24" stroke-width="1.8" fill="none" stroke-linecap="round"/>
     <circle class="cem-smoke" cx="57" cy="26" r="2.6" fill="#d1d5db"/><circle class="cem-smoke" style="animation-delay:-1.3s" cx="56" cy="27" r="2" fill="#e5e7eb"/>`],

  phoenix: (u) => [
    lg(`p${u}`, 0, 0, 0, 1, [[0, '#fde047'], [1, '#ea580c']]) + lg(`f${u}`, 1, 0, 0, 1, [[0, '#fef08a'], [.5, '#f97316'], [1, '#dc2626']]) + lg(`t${u}`, 0, 0, 0, 1, [[0, '#f97316'], [1, '#be123c']]),
    `<path class="cem-flick2" d="M26 42c-7 5-14 10-21 18 7-3 12-3.5 16-5-3.5 3.5-5 6-5.5 7 6.5-3.5 12-8 15.5-15-1 5-1 9 .5 13 2.5-6 3.5-11 2.5-16Z" fill="url(#t${u})" ${ln(1.8)}/>
     <path d="M23 41c-1-9 7-14 16-12.5 7 1 11 6 9 12-2.5 6.5-19 9.5-25 .5Z" fill="url(#p${u})" ${ln()}/>
     <path d="M39 30c2-4.5 10-4.5 12.5-2-1.5 4-5.5 6-9.5 6Z" fill="url(#p${u})" ${ln(1.8)}/>
     <path class="cem-flick3" d="M42 19c-2-6 1-10.5 3-14 .5 4.5 2.5 6 3.5 2 1.5 4 2 8 1 12Z" fill="#f97316" ${ln(1.6)}/>
     <circle cx="46" cy="24" r="6.5" fill="url(#p${u})" ${ln()}/>
     <path d="m52 21.5 7 3-7 2.5Z" fill="#fbbf24" ${ln(1.6)}/>
     <circle cx="47.5" cy="23" r="1.4" fill="#1c1917"/>
     <g class="cem-flap"><path d="M35 33c-7-10-16-17-28-20 5 4 7 7.5 7.5 10-4-1.5-7.5-1.5-11.5 0 6 3 10 5.5 12.5 8-3.5 0-6 1-8.5 2.5 9 2 17 4 24 6.5Z" fill="url(#f${u})" ${ln()}/>
     <path d="M30 35c-8-6-14-9-20-10.5M27 37.5c-6-3.5-12-4.5-16-4.5" stroke="#fff7ed" stroke-width="1.3" fill="none" opacity=".55" stroke-linecap="round"/></g>`],

  galaxy: (u) => [
    rg(`c${u}`, [[0, '#ffffff'], [.35, '#f5d0fe'], [1, '#c084fc', 0]]) + rg(`h${u}`, [[0, '#7c3aed', .55], [1, '#1e1b4b', 0]]) + lg(`r${u}`, 0, 0, 1, 1, [[0, '#f0abfc'], [1, '#6366f1']]),
    `<circle cx="32" cy="32" r="29" fill="url(#h${u})"/>
     <g class="cem-spin">${[0, 180].map((a) => `<g transform="rotate(${a} 32 32)"><path d="M32 32c2-10 16-11 20-1 3 9-5 21-19 22-8 .5-15-3-19-8" stroke="url(#r${u})" stroke-width="4.6" fill="none" stroke-linecap="round" opacity=".95"/><path d="M32 32c2-10 16-11 20-1 3 9-5 21-19 22-8 .5-15-3-19-8" stroke="#fff" stroke-width="1.2" fill="none" stroke-linecap="round" opacity=".6"/><circle cx="51" cy="40" r="1.2" fill="#fff"/><circle cx="24" cy="51" r="1" fill="#fff"/></g>`).join('')}</g>
     <circle cx="32" cy="32" r="11" fill="url(#c${u})"/>
     ${[[9, 13, 1.1, 0], [55, 9, .9, -.4], [57, 53, 1.2, -.8], [7, 50, .8, -1.2], [44, 59, .7, -.3]].map(([x, y, r, d]) => `<circle class="cem-tw" style="animation-delay:${d}s" cx="${x}" cy="${y}" r="${r}" fill="#fff"/>`).join('')}`],

  shooting: (u) => [
    lg(`q${u}`, 0, 0, 0, 1, [[0, '#fef9c3'], [1, '#f59e0b']]) + lg(`z${u}`, 36, 27, 5, 58, [[0, '#fde047', .95], [1, '#f472b6', 0]], 'gradientUnits="userSpaceOnUse"'),
    `<g class="cem-whoosh"><path d="M36 27 6 57" stroke="url(#z${u})" stroke-width="7" stroke-linecap="round"/>
     <path d="M33 21 12 42" stroke="url(#z${u})" stroke-width="3.4" stroke-linecap="round" opacity=".8"/>
     <path d="M41 31 23 50" stroke="url(#z${u})" stroke-width="3" stroke-linecap="round" opacity=".7"/>
     <path d="${P5}" fill="url(#q${u})" ${ln()}/>
     <path d="M39 15.5 37.5 20" stroke="#fff" stroke-width="1.6" opacity=".8" stroke-linecap="round"/>
     <path class="cem-tw" d="${star4(56, 8, 3.2)}" fill="#fff"/><path class="cem-tw" style="animation-delay:-.8s" d="${star4(58, 34, 2.2)}" fill="#fff"/></g>`],
};

// preview_key → glyphs [art, unicode label]. Keep in sync with EMOJI_GLYPHS
// in backend/src/social/guilds.js (the server checks the glyph index).
export const EMOJI_PACKS = {
  emoji_slot_spin:   [['slot', '🎰']],
  emoji_clover:      [['clover', '🍀']],
  emoji_dice:        [['dice', '🎲']],
  emoji_joker:       [['joker', '🃏']],
  emoji_skull_set:   [['skull', '💀'], ['crossbones', '☠️']],
  emoji_flame_set:   [['fire', '🔥'], ['volcano', '🌋']],
  emoji_gem_set:     [['gem', '💎'], ['sparkIce', '✨']],
  emoji_crown_set:   [['crown', '👑'], ['sparkGold', '✨']],
  emoji_bolt_set:    [['bolt', '⚡'], ['storm', '🌩️']],
  emoji_dragon_set:  [['dragon', '🐉'], ['dragonfire', '🔥']],
  emoji_phoenix_set: [['phoenix', '🐦‍🔥'], ['sparkFire', '✨']],
  emoji_cosmic_set:  [['galaxy', '🌌'], ['shooting', '🌠']],
};

const LIVE = new Set(['Epic', 'Legendary', 'Exotic']);
const TIERS = new Set(['Common', 'Rare', 'Epic', 'Legendary', 'Exotic']);

const CSS = `
.cem{position:relative;display:inline-block;vertical-align:middle;width:var(--cem-s,84px);height:var(--cem-s,84px);flex:none}
.cem .cem-svg{width:100%;height:100%;display:block;overflow:visible;filter:drop-shadow(0 3px 4px rgba(0,0,0,.55))}
.cem .cem-shine,.cem .cem-orb{display:none}
.cem-t-Rare .cem-svg{animation:cem-bob 2.6s ease-in-out infinite}
.cem-t-Epic .cem-svg{animation:cem-bob 2.6s ease-in-out infinite,cem-glowE 2.6s ease-in-out infinite}
.cem-t-Legendary .cem-svg{animation:cem-bob 2.6s ease-in-out infinite,cem-glowL 2s ease-in-out infinite}
.cem-t-Exotic .cem-svg{animation:cem-bob 2.2s ease-in-out infinite,cem-glowX 3s linear infinite}
.cem-t-Legendary .cem-shine,.cem-t-Exotic .cem-shine{display:inline}
.cem-sh{animation:cem-sweep 3.4s ease-in-out infinite}
.cem-orb{position:absolute;left:50%;top:50%;width:6px;height:6px;margin:-3px;border-radius:50%;background:#fff;box-shadow:0 0 8px 2px var(--cem-oc,#f97316);pointer-events:none}
.cem-t-Exotic .cem-orb{display:block;animation:cem-orbit 3.2s linear infinite}
.cem-t-Exotic .cem-orb:nth-of-type(2){animation-delay:-1.07s;--cem-oc:#a855f7}
.cem-t-Exotic .cem-orb:nth-of-type(3){animation-delay:-2.13s;--cem-oc:#22d3ee}
@keyframes cem-bob{50%{transform:translateY(-4%)}}
@keyframes cem-glowE{0%,100%{filter:drop-shadow(0 0 2px rgba(168,85,247,.35))}50%{filter:drop-shadow(0 0 9px rgba(168,85,247,.85))}}
@keyframes cem-glowL{0%,100%{filter:drop-shadow(0 0 4px rgba(212,175,55,.45))}50%{filter:drop-shadow(0 0 13px rgba(250,204,21,.95))}}
@keyframes cem-glowX{0%{filter:drop-shadow(0 0 10px #f97316)}33%{filter:drop-shadow(0 0 12px #a855f7)}66%{filter:drop-shadow(0 0 12px #22d3ee)}100%{filter:drop-shadow(0 0 10px #f97316)}}
@keyframes cem-sweep{0%{transform:translateX(0)}55%,100%{transform:translateX(120px)}}
@keyframes cem-orbit{from{transform:rotate(0) translateX(calc(var(--cem-s,84px)*.56)) scale(.7)}50%{transform:rotate(180deg) translateX(calc(var(--cem-s,84px)*.56)) scale(1.2)}to{transform:rotate(360deg) translateX(calc(var(--cem-s,84px)*.56)) scale(.7)}}
.cem-live .cem-flick{transform-origin:32px 58px;animation:cem-flick .8s ease-in-out infinite alternate}
.cem-live .cem-flick2{transform-origin:31px 46px;animation:cem-flick .65s ease-in-out infinite alternate}
.cem-live .cem-flick3{transform-origin:46px 19px;animation:cem-flick .55s ease-in-out infinite alternate}
.cem-live .cem-reel{animation:cem-reel 3.2s cubic-bezier(.2,.7,.3,1) infinite}
.cem-live .cem-blink{animation:cem-blink 1s steps(2) infinite}
.cem-live .cem-sway{transform-origin:33px 58px;animation:cem-sway 3s ease-in-out infinite}
.cem-live .cem-roll{transform-origin:32px 32px;animation:cem-roll 2.6s ease-in-out infinite}
.cem-live .cem-jingle{transform-box:fill-box;transform-origin:50% 0;animation:cem-jingle .5s ease-in-out infinite alternate}
.cem-eye,.cem-smoke{opacity:0}
.cem-live .cem-eye{animation:cem-eye 1.8s ease-in-out infinite}
.cem-live .cem-blob{animation:cem-blob 1.9s ease-out infinite}
.cem-live .cem-tw{transform-box:fill-box;transform-origin:center;animation:cem-tw 1.7s ease-in-out infinite}
.cem-live .cem-zap{animation:cem-zap 2.4s steps(1) infinite}
.cem-live .cem-lid{transform-box:fill-box;transform-origin:center;animation:cem-lid 3.4s infinite}
.cem-live .cem-whisk{transform-origin:53px 36px;animation:cem-sway 2.2s ease-in-out infinite}
.cem-live .cem-smoke{transform-box:fill-box;transform-origin:center;animation:cem-smoke 2.6s ease-out infinite}
.cem-live .cem-flap{transform-origin:34px 37px;animation:cem-flap 1.1s ease-in-out infinite}
.cem-live .cem-spin{transform-origin:32px 32px;animation:cem-spin 16s linear infinite}
.cem-live .cem-whoosh{animation:cem-whoosh 1.6s ease-in-out infinite alternate}
@keyframes cem-flick{0%{transform:scale(1,1)}50%{transform:scale(.95,1.06)}100%{transform:scale(1.04,.96)}}
@keyframes cem-reel{0%{transform:translateY(-68px)}45%,100%{transform:translateY(0)}}
@keyframes cem-blink{50%{opacity:.25}}
@keyframes cem-sway{0%,100%{transform:rotate(-5deg)}50%{transform:rotate(5deg)}}
@keyframes cem-roll{0%,65%,100%{transform:rotate(0)}75%{transform:rotate(-10deg)}87%{transform:rotate(7deg)}}
@keyframes cem-jingle{from{transform:rotate(-14deg)}to{transform:rotate(14deg)}}
@keyframes cem-eye{50%{opacity:.95}}
@keyframes cem-blob{0%{transform:translateY(7px);opacity:0}25%{opacity:1}100%{transform:translateY(-9px);opacity:0}}
@keyframes cem-tw{50%{transform:scale(.55);opacity:.55}}
@keyframes cem-zap{0%,86%{opacity:1}88%{opacity:.3}90%{opacity:1}92%{opacity:.35}94%,100%{opacity:1}}
@keyframes cem-lid{0%,90%,100%{transform:scaleY(1)}95%{transform:scaleY(.1)}}
@keyframes cem-smoke{0%{transform:translate(0,0) scale(.4);opacity:0}30%{opacity:.8}100%{transform:translate(5px,-9px) scale(1.4);opacity:0}}
@keyframes cem-flap{0%,100%{transform:rotate(0)}50%{transform:rotate(-12deg)}}
@keyframes cem-spin{to{transform:rotate(360deg)}}
@keyframes cem-whoosh{from{transform:translate(-1.5px,1.5px)}to{transform:translate(1.5px,-1.5px)}}
@media(prefers-reduced-motion:reduce){.cem *{animation:none!important}}
`;

function ensureCSS() {
  if (typeof document === 'undefined' || document.getElementById('cem-css')) return;
  const s = document.createElement('style');
  s.id = 'cem-css';
  s.textContent = CSS;
  document.head.appendChild(s);
}

/** Glyphs in a pack: [[art, unicode], ...] (empty for unknown keys). */
export function emojiGlyphs(key) { return EMOJI_PACKS[key] || []; }

let uid = 0;
/** One sticker as an HTML string. size in px. Unknown key/index → ''. */
export function emojiSticker(key, i = 0, rarity = 'Common', size = 84) {
  const g = emojiGlyphs(key)[i];
  if (!g || !ART[g[0]]) return '';
  ensureCSS();
  const t = TIERS.has(rarity) ? rarity : 'Common';
  const u = `cem${++uid}`, [defs, body] = ART[g[0]](u);
  return `<span class="cem cem-t-${t}${LIVE.has(t) ? ' cem-live' : ''}" style="--cem-s:${size}px" role="img" aria-label="${g[1]}"><svg class="cem-svg" viewBox="0 0 64 64" aria-hidden="true"><defs>${defs}
    <mask id="m${u}" maskUnits="userSpaceOnUse" x="0" y="0" width="64" height="64" style="mask-type:alpha"><use href="#a${u}"/></mask>
    ${lg(`sh${u}`, 0, 0, 1, 0, [[0, '#fff', 0], [.5, '#fff', .8], [1, '#fff', 0]])}</defs>
    <g id="a${u}">${body}</g>
    <g class="cem-shine" mask="url(#m${u})"><g transform="rotate(20 32 32)"><rect class="cem-sh" x="-46" y="-12" width="22" height="88" fill="url(#sh${u})"/></g></g>
  </svg><i class="cem-orb"></i><i class="cem-orb"></i><i class="cem-orb"></i></span>`;
}
