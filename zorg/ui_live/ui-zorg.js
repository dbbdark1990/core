/* ui-zorg: pagina Zorg voor ui-live. Leest sensor.zorg_data (ingepakt), zorg_jaren en zorg_antwoord; stuurt opdrachten naar MQTT zorg/opdracht.
   De AI-agent zelf draait in de AI-supervisor; deze pagina toont zijn stand en verwijst naar zijn pagina's.
   Rekent in centen. Een onbekende waarde blijft onbekend en wordt nooit geschat. */
(() => {
'use strict';
/* ── aan te vinken zorg: [sleutel, naam, categorieën in de bron, soort invoer, uitleg] ── */
const ZORG = [
  ['Behandelingen', [
    ['fysio', 'Fysiotherapie', ['fysio'], 'keer'],
    ['oefen', 'Oefentherapie', ['oefentherapie'], 'keer'],
    ['chiro', 'Chiropractie en osteopathie', ['chiropractie_osteopathie', 'alternatieve_geneeswijzen'], 'keer', 'Valt vaak onder alternatieve geneeswijzen. Controleer of je behandelaar bij een erkende beroepsvereniging zit.'],
    ['alt', 'Alternatieve geneeskunde', ['alternatieve_geneeswijzen'], 'keer'],
    ['acu', 'Acupunctuur', ['acupunctuur', 'alternatieve_geneeswijzen'], 'keer'],
    ['homeo', 'Homeopathische middelen', ['homeopathische_middelen'], 'jaar'],
    ['podo', 'Podotherapie', ['podotherapie'], 'jaar'],
    ['huid', 'Huidtherapie', ['huidtherapie'], 'jaar'],
    ['dieet', 'Diëtetiek', ['dietetiek'], 'jaar'],
    ['psych', 'Psychologische zorg (extra)', ['psychologische_zorg_extra', 'mindfulness'], 'jaar']]],
  ['Ogen en oren', [
    ['bril', 'Bril of contactlenzen', ['bril_lenzen'], 'jaar', 'Vul de kosten per jaar in: een bril van € 300 die 3 jaar meegaat is € 100.'],
    ['sclera', 'Scleralenzen (medisch)', ['hulpmiddelen'], 'jaar', 'Vergoeding uit de basisverzekering hangt af van de medische indicatie; dat staat niet in deze bron. Vraag het na bij de verzekeraar.'],
    ['laser', 'Ooglaseren', ['ooglaser'], 'jaar'],
    ['hoor', 'Hoortoestel (eigen bijdrage)', ['hoortoestel'], 'jaar']]],
  ['Tanden', [
    ['tandc', 'Tandarts: controle', ['tand_controle'], 'jaar'],
    ['tandb', 'Tandarts: behandeling', ['tand_behandeling'], 'jaar'],
    ['kroon', 'Kronen en bruggen', ['tand_kronen_bruggen'], 'jaar'],
    ['beugelk', 'Beugel kind', ['orthodontie_kind'], 'jaar', 'Let op wachttijden.'],
    ['beugelv', 'Beugel volwassene', ['orthodontie_volwassen'], 'jaar']]],
  ['Medicijnen en hulpmiddelen', [
    ['medic', 'Medicijnen: eigen bijdrage', ['medicijnen_eigen_bijdrage'], 'jaar'],
    ['antic', 'Anticonceptie', ['anticonceptie'], 'jaar'],
    ['steun', 'Steunzolen', ['steunzolen'], 'jaar'],
    ['hulp', 'Overige hulpmiddelen', ['hulpmiddelen'], 'jaar']]],
  ['Reizen en preventie', [
    ['reis', 'Spoedzorg buitenland (extra)', ['buitenland_spoed'], 'jaar'],
    ['vacc', 'Reisvaccinaties', ['vaccinaties_reis'], 'jaar'],
    ['prev', 'Cursussen en preventie', ['preventie_cursus'], 'jaar'],
    ['sport', 'Sportmedisch onderzoek', ['sportmedisch'], 'jaar'],
    ['rook', 'Stoppen met roken', ['stoppen_met_roken'], 'jaar'],
    ['overg', 'Overgangsconsulent', ['overgangsconsulent'], 'jaar'],
    ['kraam', 'Kraamzorg: eigen bijdrage', ['kraamzorg_eigen_bijdrage'], 'jaar']]]];
const ALLE = ZORG.flatMap(g => g[1]).map(([k, naam, cat, inv, uitleg]) => ({ k, naam, cat, inv, uitleg }));
const JAREN = { '2jaar': 2, '3jaar': 3, '4jaar': 4, '5jaar': 5 };

/* ── rekenkern (ook los te testen in Node) ── */
const R = {};
/* wat vergoedt één pakket voor de aangevinkte zorg van één persoon? */
R.vergoed = (pakketten, wensen) => {
  const pot = {}; let over = 0; const regels = [];
  for (const w of wensen) {
    const z = ALLE.find(a => a.k === w.k); if (!z) continue;
    const kosten = z.inv === 'keer' ? (w.keer || 0) * (w.prijs || 0) : (w.jaar || 0);
    const ingevuld = z.inv === 'keer' ? w.keer > 0 && w.prijs > 0 : w.jaar > 0;
    let beste = null;
    for (const p of pakketten) {
      const cat = z.cat.find(c => p.dek.some(d => d.c === c));
      if (!cat) { if (p.deels && !(p.niet || []).some(c => z.cat.includes(c))) beste = beste || { v: 0, st: 'onbekend', t: 'niet ingevoerd in de gecontroleerde bron', p }; continue; }
      let som = 0; const ds = p.dek.filter(d => d.c === cat); let st = 'gedekt', t = ''; const af = [];
      for (const d of ds) {
        const kaal = d.n == null && d.max == null && d.keer == null && d.pct == null;
        const levenslang = d.per === 'looptijd';
        if (kaal && !/volledig/i.test(d.t) || levenslang) { if (!som) { st = 'onduidelijk'; t = d.t || 'bron noemt geen maximum'; } continue; }
        const j = JAREN[d.per] || 1, id = p.id + '|' + [cat, ...d.met].sort().join('+');
        const rest = pot[id] || { n: d.n == null ? Infinity : d.n / j, m: d.max == null ? Infinity : d.max / j };
        const pct = (d.pct == null ? 100 : d.pct) / 100; let v, n = 0;
        if (z.inv === 'keer') {
          n = Math.min(w.keer || 0, rest.n);
          v = n * Math.min((w.prijs || 0) * pct, d.keer == null ? Infinity : d.keer);
        } else v = d.n != null && d.max == null ? null : kosten * pct;
        if (v == null) { st = 'onduidelijk'; t = `bron noemt ${d.n}× zonder bedrag`; continue; }
        v = Math.round(Math.min(v, rest.m));
        const deel = { id, rest: { n: rest.n - n, m: rest.m - v }, v };
        if (d.stapel) { som += v; af.push(deel); st = 'gedekt'; t = d.t; } else if (v > som || !af.length) { som = v; af.splice(0, af.length, deel); st = 'gedekt'; t = d.t; }
      }
      som = Math.min(som, kosten);
      if (!beste || som > beste.v || beste.st !== 'gedekt' && st === 'gedekt') beste = { v: som, st, t, p, af, cat };
    }
    if (beste && beste.af) for (const a of beste.af) pot[a.id] = a.rest;
    const v = beste ? beste.v : 0; over += kosten - v;
    regels.push({ k: w.k, naam: z.naam, kosten, v, ingevuld, st: beste ? beste.st : 'niet genoemd', t: beste ? beste.t : '', pak: beste && beste.p ? beste.p.naam : '' });
  }
  return { over, regels };
};
/* alle keuzes voor aanvullend: niets, één pakket, één tandpakket of allebei; in een combinatiepakket zit tand al */
R.combis = pk => {
  const a = pk.filter(p => p.soort !== 'tand'), t = pk.filter(p => p.soort === 'tand');
  return [[], ...a.map(x => [x]), ...t.map(x => [x]), ...a.filter(x => x.soort !== 'combinatie').flatMap(x => t.map(y => [x, y]))];
};
/* zelfde pakket in een ander jaar: op naam, zonder merknaam en leestekens */
R.pakket = p => { const kaal = s => s.toLowerCase().normalize('NFD').replace(/\+(?!.*\w{3})/g, 'plus').replace(/[^a-z0-9]/g, ''), l = kaal(p.label || ''); return kaal(p.naam).split(l).join('').replace(/^(nn|uc)/, '') || kaal(p.naam); };
R.korting = (cent, pct) => Math.round(cent * (100 - (pct || 0)) / 100);
R.bereken = (jaar, pakketten, pr, extra) => {
  const col = pr.collectief && extra && extra.collectief ? extra.collectief.find(c => c.id === pr.collectief) : null;
  const perV = {}; for (const p of pakketten) if (p.cent != null && !p.groep && !p.dicht) (perV[p.vid] = perV[p.vid] || []).push(p);
  const past = (k, b) => !k.bij || !k.bij.length || k.bij.includes(b.id);
  const metCol = b => col && (!col.basis || col.basis.includes(b.id));
  const keuzes = {};
  const voorV = b => {
    const pk = (perV[b.vid] || []).filter(k => past(k, b)), mc = metCol(b), kort = p => mc ? (col.korting[p.id] || 0) : 0, vid = b.vid + '|' + mc + pk.map(k => k.id).join();
    if (keuzes[vid]) return keuzes[vid];
    const cs = R.combis(pk);
    const vol = pr.volw.map(v => cs.map(c => {
      const g = R.vergoed(c, v.zorg); const prem = c.reduce((s, p) => s + R.korting(p.cent, kort(p)), 0);
      return { c, prem, g, tot: prem * 12 + g.over };
    }).sort((x, y) => x.tot - y.tot || x.c.length - y.c.length));
    let best = null;
    if (!pr.kinderen || !pr.kind.length) best = { v: vol.map(l => l[0]), k: null, tot: vol.reduce((s, l) => s + l[0].tot, 0) };
    else {   /* kinderen mogen mee op het pakket van een van de ouders */
      const kc = cs.map(c => {
        const bek = c.every(p => p.kind != null), prem = c.reduce((s, p) => s + R.korting(p.kind || 0, kort(p)), 0), g = R.vergoed(c, pr.kind);
        return { c, prem, g, bek, tot: (prem * 12 + g.over) * pr.kinderen };
      });
      const zoek = c => cs.indexOf(c); const v2 = vol[1] || [null];
      for (const a of vol[0]) for (const b of v2) {
        const opt = [0, zoek(a.c), ...(b ? [zoek(b.c)] : [])].map(i => kc[i]).filter(x => x.bek || !x.c.length).sort((x, y) => x.tot - y.tot)[0];
        const tot = a.tot + (b ? b.tot : 0) + opt.tot;
        if (!best || tot < best.tot) best = { v: b ? [a, b] : [a], k: opt, tot };
      }
    }
    return (keuzes[vid] = best);
  };
  return jaar.basis.map(p => {
    const er = pr.volw.map(v => p.er[v.er || '0']); if (er.some(x => x == null)) return null;
    const best = voorV(p), bekend = !!(perV[p.vid] || []).length;
    const wens = pr.volw.some(v => v.zorg.length) || pr.kinderen && pr.kind.length;
    const bas = er.reduce((s, x) => s + x, 0) * 12;
    const eigen = jaar.wet.er == null ? null : pr.volw.reduce((s, v) => s + (v.erop ? jaar.wet.er + 100 * +(v.er || 0) : 0), 0);
    const aan = (best.v.reduce((s, x) => s + x.prem, 0) + (best.k ? best.k.prem * pr.kinderen : 0)) * 12;
    const zelf = best.v.reduce((s, x) => s + x.g.over, 0) + (best.k ? best.k.g.over * pr.kinderen : 0);
    const alle = [...best.v.map((x, i) => ({ wie: 'Volwassene ' + (i + 1), ...x })), ...(best.k ? [{ wie: 'Per kind', ...best.k }] : [])];
    const onzeker = []; const ct = ((jaar.controle || {}).per || {})[p.id]; if (ct && ct.st === 'verschil') onzeker.push('Tweede bron noemt een andere premie; controleer bij de verzekeraar');
    if (wens && !bekend) onzeker.push('Aanvullende pakketten van deze verzekeraar: ONBEKEND, niet in MCP-bron');
    if (eigen == null) onzeker.push('Eigen risico: ONBEKEND');
    if (p.def === false) onzeker.push('Premie is nog niet definitief');
    for (const a of alle) for (const g of a.g.regels) if (g.st === 'onduidelijk' || g.st === 'onbekend') onzeker.push(`${a.wie}, ${g.naam}: ${g.t}; niet als vergoeding geteld`);
    if (pr.kinderen && pr.kind.length && (perV[p.vid] || []).some(k => k.kind == null)) onzeker.push('Van een deel van de pakketten is de prijs voor kinderen onbekend; die doen voor de kinderen niet mee');
    for (const a of alle) for (const c of a.c) { for (const t of c.let || []) onzeker.push(`${c.naam}: ${t}`); if (c.maxlft) onzeker.push(`${c.naam}: alleen af te sluiten tot ${c.maxlft} jaar`); if (c.wacht > 0) onzeker.push(`${a.wie}, ${c.naam}: wachttijd ${c.wacht} maanden voor een deel van de zorg`); if (c.accept && c.accept !== 'geen') onzeker.push(`${c.naam}: ${c.accept === 'onbekend' ? 'medische acceptatie en wachttijd niet gecontroleerd' : 'medische acceptatie mogelijk nodig'}`); }
    return { p, alle, bekend: bekend || !wens, basis: bas, aanvullend: aan, eigenrisico: eigen, zelf, tot: bas + aan + (eigen || 0) + zelf, onzeker: [...new Set(onzeker)], col: metCol(p) ? col : null };
  }).filter(Boolean).sort((a, b) => a.tot - b.tot);
};
R.som = b => ['basis', 'aanvullend', 'eigenrisico', 'zelf'].reduce((s, k) => b[k] == null ? s : s + b[k], 0);
R.ALLE = ALLE;
if (typeof module !== 'undefined' && module.exports) { module.exports = R; return; }

/* ── weergave ── */
const E = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const eu = c => c == null ? '–' : (c < 0 ? '−' : '') + '€ ' + (Math.abs(c) / 100).toLocaleString('nl-NL', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const ver = c => c == null ? '–' : (c > 0 ? '+' : '') + eu(c);
const web = u => /^https:\/\//.test(u || '') ? E(u) : '';
const lnk = (u, t) => web(u) ? `<a href="${web(u)}" target="_blank" rel="noopener noreferrer">${E(t)}</a>` : E(t);
const tijd = t => { const d = new Date(t); return isNaN(d) ? 'onbekend' : d.toLocaleString('nl-NL', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
const cent = s => { const t = String(s).trim().replace(/[€\s]/g, '').replace(/\.(?=\d{3}(\D|$))/g, '').replace(',', '.'); if (t === '') return null; const n = Number(t); return isFinite(n) && n >= 0 && n <= 100000 ? Math.round(n * 100) : NaN; };
const inv = c => c ? (c / 100).toFixed(2).replace('.', ',') : '';
const POST = [['basis', 'Premie basis'], ['aanvullend', 'Premie aanvullend'], ['eigenrisico', 'Eigen risico'], ['zelf', 'Zelf betaald']];
const KLEUR = ['var(--z-b1)', 'var(--z-b2)', 'var(--z-b3)', 'var(--z-b4)'];
const TABS = [['keuze', 'Zorg kiezen'], ['vergelijk', 'Vergelijken'], ['jaren', 'Jaaroverzicht'], ['historie', 'Historie'], ['agent', 'AI-agent'], ['bron', 'Herkomst']];
const leeg = () => ({ volw: [{ er: '0', erop: false, zorg: [] }, { er: '0', erop: false, zorg: [] }], kinderen: 2, kind: [], collectief: '' });
const CSS = `
:host{--z-t:var(--t1,var(--primary-text-color,#e8eef4));--z-t2:var(--t2,var(--secondary-text-color,#a7b4c0));--z-kaart:var(--kaart,#141b23);--z-tegel:var(--tegel,#18222c);
--z-lijn:var(--lijn,#323c45);--z-rand:#3a4a59;--z-acc:#3d4d5c;--z-ok:var(--ok,#43b866);--z-let:var(--let,#d9a441);--z-fout:var(--fout,#f07178);--z-bl:#3291f0;
--z-b1:#3987e5;--z-b2:#199e70;--z-b3:#c98500;--z-b4:#d55181;display:block;color:var(--z-t);font-size:14px;line-height:1.45}
*{box-sizing:border-box}a{color:#6fb3f7}h2{font-size:15px;margin:0}h3{font-size:14px;margin:0 0 6px}p{margin:0 0 8px}ul{margin:0 0 8px;padding-left:18px}
.w{max-width:1180px;margin:0 auto;padding:12px;display:grid;gap:14px}
.k{background:var(--z-kaart);border:1px solid var(--z-rand);border-radius:16px;overflow:hidden}.kk{padding:12px 16px;border-bottom:1px solid var(--z-lijn);display:flex;gap:10px;align-items:center;flex-wrap:wrap}.kk small{margin-left:auto}
.kb{padding:14px 16px}small,.z{color:var(--z-t2);font-size:12.5px}
.tabs{display:flex;gap:6px;flex-wrap:wrap}.tabs button{white-space:nowrap}
button,select,input{font:inherit;color:var(--z-t);background:#101820;border:1px solid var(--z-rand);border-radius:10px;padding:8px 13px;min-height:40px}
button{cursor:pointer;font-weight:600}button:hover{border-color:#5b7188}button.aan{background:var(--z-bl);border-color:var(--z-bl);color:#06121f}button:disabled{opacity:.45;cursor:default}
:focus-visible{outline:2px solid #8cc4ff;outline-offset:2px}input[type=text]{width:92px;text-align:right}input.kort{width:64px}
input[type=checkbox]{appearance:none;width:24px;height:24px;min-height:0;padding:0;border-radius:7px;margin:0;cursor:pointer;display:inline-grid;place-content:center;flex:none}
input[type=checkbox]:checked{background:var(--z-bl);border-color:var(--z-bl)}input[type=checkbox]:checked::after{content:'';width:12px;height:7px;border:solid #06121f;border-width:0 0 3px 3px;transform:translateY(-2px) rotate(-45deg)}
.tg{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:12px}.t{background:var(--z-tegel);border-left:3px solid var(--z-acc);border-radius:12px;padding:12px 14px}
.t span{display:block;font-size:12px;text-transform:uppercase;color:var(--z-t2)}.t b{font-size:20px;display:block;margin:2px 0;font-variant-numeric:tabular-nums}
.let{border:1px solid #c08d3e;background:#2b2b25;border-radius:12px;padding:10px 14px}.let.f{border-color:#b4535a;background:#2c1f24}.let+.let{margin-top:8px}
.rij{display:flex;gap:12px;align-items:center;padding:10px 0;border-bottom:1px solid var(--z-lijn);flex-wrap:wrap}.rij:last-child{border-bottom:0}.rij>.n{flex:1 1 210px;min-width:0}
.wie{display:flex;gap:10px 18px;flex-wrap:wrap}.wie label{display:flex;gap:7px;align-items:center;cursor:pointer;min-height:40px}.inv{flex-basis:100%;display:flex;flex-wrap:wrap;gap:8px 20px;padding-left:2px}.inv label{display:flex;gap:6px;align-items:center}
.g{columns:2 440px;column-gap:14px}.g>.k{break-inside:avoid;margin-bottom:14px}
.o{background:var(--z-tegel);border-left:3px solid var(--z-acc);border-radius:12px;padding:12px 14px;margin-bottom:10px}.o.eerst{border-left-color:var(--z-ok);background:#17282a}
.ok{display:flex;gap:10px;align-items:flex-start;flex-wrap:wrap}.ok .n{flex:1 1 200px}.ok .b{text-align:right;font-variant-numeric:tabular-nums}.ok .b b{font-size:19px;display:block}
.balk{display:flex;gap:2px;height:10px;margin:10px 0 6px}.balk i{border-radius:3px;min-width:2px}.leg{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:12.5px;color:var(--z-t2)}.leg i{display:inline-block;width:9px;height:9px;border-radius:3px;margin-right:5px}
.act{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}.sc{overflow-x:auto}table{border-collapse:collapse;width:100%;font-variant-numeric:tabular-nums}th,td{padding:9px 10px;text-align:right;border-bottom:1px solid var(--z-lijn);vertical-align:top}th:first-child,td:first-child{text-align:left}thead th{color:var(--z-t2);font-size:12.5px;font-weight:600}tr.tot td,tr.tot th{font-weight:700}
.p{display:inline-block;border-radius:99px;padding:1px 9px;font-size:12px;border:1px solid currentColor}.p.ok1{color:var(--z-ok)}.p.let1{color:var(--z-let)}details>summary{cursor:pointer;padding:6px 0;color:#6fb3f7;min-height:32px}.mel{position:sticky;bottom:10px;z-index:2}
.act:empty{display:none}@media(max-width:560px){.tabs button{flex:1 1 30%;padding:8px 6px}.w{padding:8px}.kb{padding:12px}.kk small{margin-left:0;flex-basis:100%}.ok .b{text-align:left}}`;

class UiZorg extends HTMLElement {
  constructor() {
    super(); this.attachShadow({ mode: 'open' });
    this.tab = 'keuze'; this.st = {}; this.kies = []; this.meer = 8; this.wacht = {}; this.pr = null;
    const s = this.shadowRoot;
    s.addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b && !b.disabled) this.klik(b.dataset); });
    s.addEventListener('change', e => { const i = e.target.closest('[data-i]'); if (i) this.invoer(i); });
  }
  setConfig(c) { this.config = c || {}; }
  getCardSize() { return 12; }
  getGridOptions() { return { columns: 'full' }; }
  set hass(h) {
    this._h = h; let anders = !this.gezet;
    for (const n of ['data', 'jaren', 'antwoord', 'ai']) {
      const x = h.states[n === 'ai' ? 'sensor.ai_zorg_stand' : 'sensor.zorg_' + n]; if (x === this.st[n]) continue;
      this.st[n] = x; anders = true;
      if (n === 'data') this.pakUit(); if (n === 'antwoord') this.antwoord(); if (n === 'jaren' && !this.vuil) this.pr = null;
    }
    if (anders) { this.gezet = true; this.teken(); }
  }
  async pakUit() {
    const g = this.a('data').gz; if (!g || g === this.gz) return; this.gz = g;
    try {
      const b = Uint8Array.from(atob(g), c => c.charCodeAt(0));
      const d = await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).json();
      if (g !== this.gz) return; this.d = d; this.uit = null; this.pakfout = null;
    } catch (e) { this.gz = null; this.pakfout = 'De gegevens van de NAS zijn onleesbaar: ' + (e.message || e); }
    this.teken();
  }
  a(n) { const s = this.st[n]; return s && s.state !== 'unavailable' ? s.attributes : {}; }
  get prof() { if (!this.pr) { const p = this.a('jaren').profiel; this.pr = p && Array.isArray(p.volw) ? JSON.parse(JSON.stringify(p)) : leeg(); this.uit = null; } return this.pr; }
  get lijst() { return Object.keys((this.d || {}).jaren || {}).sort(); }
  get jaar() { const l = this.lijst, d = new Date(), w = String(d.getFullYear() + (d.getMonth() >= 9 ? 1 : 0)); return this.jr && l.includes(this.jr) ? this.jr : l.includes(w) ? w : l[l.length - 1]; }
  get extra() { const x = (this.d || {}).extra; return x && String(x.jaar) === this.jaar ? x : null; }
  get uitk() {
    if (!this.uit) { const j = ((this.d || {}).jaren || {})[this.jaar]; if (!j) return []; this.uit = R.bereken(j, j.aanvullend, this.prof, this.extra); }
    return this.uit;
  }
  stuur(o, klaar) {
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); this.mel = null;
    this.wacht[id] = { klaar, t: setTimeout(() => { if (this.wacht[id]) { delete this.wacht[id]; this.mel = ['f', 'De Zorg-dienst op de NAS antwoordt niet. Er is niets bevestigd.']; this.teken(); } }, 45000) };
    return this._h.callService('mqtt', 'publish', { topic: 'zorg/opdracht', payload: JSON.stringify({ ...o, id }), qos: 1, retain: false })
      .catch(e => { clearTimeout(this.wacht[id] && this.wacht[id].t); delete this.wacht[id]; this.mel = ['f', 'Versturen mislukt: ' + (e.message || e)]; this.teken(); });
  }
  antwoord() {
    const r = this.a('antwoord'), w = this.wacht[r.id]; if (!w) return; clearTimeout(w.t); delete this.wacht[r.id];
    if (!r.ok) this.mel = ['f', r.fout]; if (w.klaar) w.klaar(r);
    if (r.ok && this.mel) { const m = this.mel; setTimeout(() => { if (this.mel === m) { this.mel = null; this.teken(); } }, 7000); }
  }
  bewaar() { this.vuil = true; this.uit = null; this.kies = []; clearTimeout(this.bt); this.bt = setTimeout(() => this.stuur({ soort: 'profiel', profiel: this.prof }, () => { this.vuil = false; }), 1200); this.teken(); }
  wensen(w) { return w === 'k' ? this.prof.kind : this.prof.volw[+w].zorg; }
  invoer(i) {
    const d = i.dataset, p = this.prof;
    if (d.i === 'zorg') { const l = this.wensen(d.w), n = l.findIndex(x => x.k === d.k); if (i.checked && n < 0) l.push(d.k === 'fysio' ? { k: d.k, prijs: 3840 } : { k: d.k }); if (!i.checked && n >= 0) l.splice(n, 1); return this.bewaar(); }
    if (d.i === 'keer') { const v = i.value.trim() === '' ? 0 : Number(i.value); if (!Number.isInteger(v) || v < 0 || v > 366) return this.fout('Vul een heel aantal in van 0 tot 366.'); this.wensen(d.w).find(x => x.k === d.k).keer = v; return this.bewaar(); }
    if (d.i === 'prijs' || d.i === 'bedrag') { const v = cent(i.value); if (Number.isNaN(v)) return this.fout('Vul een bedrag in, bijvoorbeeld 65,00.'); this.wensen(d.w).find(x => x.k === d.k)[d.i === 'prijs' ? 'prijs' : 'jaar'] = v || 0; return this.bewaar(); }
    if (d.i === 'volw') { const n = +i.value; while (p.volw.length < n) p.volw.push({ er: '0', erop: false, zorg: [] }); p.volw.length = n; return this.bewaar(); }
    if (d.i === 'kinderen') { p.kinderen = +i.value; return this.bewaar(); }
    if (d.i === 'er') { p.volw[+d.w].er = i.value; return this.bewaar(); }
    if (d.i === 'erop') { p.volw[+d.w].erop = i.checked; return this.bewaar(); }
    if (d.i === 'col') { p.collectief = i.checked ? d.k : ''; return this.bewaar(); }
    if (d.i === 'jaar') { this.jr = i.value; this.uit = null; this.kies = []; return this.teken(); }
    if (d.i === 'kies') { this.kies = i.checked ? [...this.kies, d.k].slice(-3) : this.kies.filter(x => x !== d.k); return this.teken(); }
    if (d.i === 'hv') { this.hv = i.value; return this.teken(); }
    if (d.i === 'ja' || d.i === 'jb') { this[d.i] = i.value; this.polis = null; return this.teken(); }
  }
  fout(t) { this.mel = ['f', t]; this.teken(); }
  klik(d) {
    const A = d.a;
    if (A === 'tab') { this.tab = d.k; if (d.v) this.hv = d.v; this.mel = null; this.zeker = null; }
    else if (A === 'ga') { history.pushState(null, '', d.k); window.dispatchEvent(new CustomEvent('location-changed', { bubbles: true, composed: true })); return; }
    else if (A === 'meer') this.meer += 12;
    else if (A === 'sluit') this.mel = null;
    else if (A === 'ververs') { this.stuur({ soort: 'ververs' }, r => { if (r.ok) this.mel = ['', 'De NAS haalt nu alles opnieuw op. Dat duurt een paar minuten.']; }); return; }
    else if (A === 'vast' || A === 'los') {
      const s = A + d.k; if (this.zeker !== s) this.zeker = s;
      else { this.zeker = null; if (A === 'los') this.stuur({ soort: 'losmaken', jaar: +d.k }, r => { if (r.ok) this.mel = ['', d.k + ' is losgemaakt.']; }); else this.zetVast(d.k); return; }
    }
    else if (A === 'echt') this.bew = this.bew === d.k ? null : d.k;
    else if (A === 'bewaar') { return this.zetWerkelijk(); }
    else if (A === 'polis') { const [a, b] = [this.ja, this.jb].map(Number).sort((x, y) => x - y); this.polis = { bezig: true }; this.stuur({ soort: 'vergelijk_jaren', polisId: d.k, jaarA: a, jaarB: b }, r => { this.polis = r; }); }
    this.teken();
  }
  prijs(o, a, c) { return R.korting(a.wie === 'Per kind' ? c.kind : c.cent, o.col ? o.col.korting[c.id] : 0); }
  oms(o) { return `${o.p.label} – ${o.p.naam}; ` + o.alle.map(x => `${x.wie}: ${x.c.length ? x.c.map(c => c.naam).join(' + ') : 'geen aanvullend'}`).join('; ') + (o.col ? `; collectief ${o.col.naam}` : ''); }
  zetVast(id) {
    const o = this.uitk.find(x => x.p.id === id), j = this.jaar, jr = this.d.jaren[j], dat = 'dataset ' + jr.dataset + ', opgehaald ' + tijd(jr.opgehaald);
    const delen = this.prof.volw.map((v, i) => ({ wie: 'Volwassene ' + (i + 1), wat: `Basis: ${o.p.label} ${o.p.naam}, vrijwillig eigen risico € ${v.er}`, cent: o.p.er[v.er] })).concat(o.alle.flatMap(a => a.c.map(c => ({ wie: a.wie, wat: `Aanvullend: ${c.naam}`, cent: this.prijs(o, a, c) }))));
    const b = [{ t: o.p.label + ' ' + o.p.naam, u: o.p.url, d: dat }, ...o.alle.flatMap(x => x.c).map(c => ({ t: c.label + ' ' + c.naam, u: c.url, d: c.peil || dat })), { t: 'Eigen risico ' + j, u: jr.wet.url, d: jr.wet.datum }, ...(o.col ? [{ t: 'Collectief ' + o.col.naam, u: o.col.url, d: o.col.peil }] : [])];
    this.stuur({ soort: 'vastzetten', jaar: +j, polisId: id, pakketIds: [...new Set(o.alle.flatMap(a => a.c.map(c => c.id)))], delen, keuze: this.oms(o), begroot: { basis: o.basis, aanvullend: o.aanvullend, eigenrisico: o.eigenrisico, zelf: o.zelf }, onzeker: o.onzeker, dataset: jr.dataset, bronnen: b.filter((x, i) => b.findIndex(y => y.u === x.u) === i) },
      r => { if (r.ok) { this.tab = 'jaren'; this.mel = ['', `Je keuze staat vast voor ${j}. Dit sluit geen verzekering af; dat doe je zelf bij de verzekeraar.`]; } });
  }
  zetWerkelijk() {
    const q = n => this.shadowRoot.getElementById('w-' + n), j = +q('jaar').value, w = {};
    if (!Number.isInteger(j) || j < 2006 || j > 2100) return this.fout('Vul een jaar in, bijvoorbeeld 2025.');
    for (const [k] of POST) { const v = cent(q(k).value); if (Number.isNaN(v)) return this.fout('Vul bedragen in als 1.234,56 of laat ze leeg.'); w[k] = v; }
    this.stuur({ soort: 'werkelijk', jaar: j, werkelijk: w, omschrijving: q('oms').value.trim() }, r => { if (r.ok) { this.bew = null; this.mel = ['', `Werkelijke kosten van ${j} opgeslagen.`]; } });
  }
  /* ── pagina's ── */
  vKeuze() {
    const p = this.prof, wie = [...p.volw.map((_, i) => [String(i), p.volw.length > 1 ? 'Volwassene ' + (i + 1) : 'Volwassene']), ...(p.kinderen ? [['k', 'Per kind']] : [])];
    const sel = (i, v, l, x = '') => `<select data-i="${i}" ${x}>${l.map(([w, t]) => `<option value="${w}" ${String(v) === String(w) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    const x = this.extra;
    const huis = `<section class="k"><div class="kk"><h2>Huishouden</h2><small>Alleen op je eigen NAS opgeslagen</small></div><div class="kb"><div class="wie">
      <label>Volwassenen ${sel('volw', p.volw.length, [[1, 1], [2, 2]])}</label><label>Kinderen onder 18 ${sel('kinderen', p.kinderen, [0, 1, 2, 3, 4, 5, 6].map(n => [n, n]))}</label></div>
      ${p.volw.map((v, i) => `<div class="rij"><div class="n">${E(wie[i][1])}</div><label>Vrijwillig eigen risico ${sel('er', v.er, [0, 100, 200, 300, 400, 500].map(n => [n, '€ ' + n]), `data-w="${i}"`)}</label><div class="wie"><label><input type="checkbox" data-i="erop" data-w="${i}" ${v.erop ? 'checked' : ''}> Eigen risico gaat op</label></div></div>`).join('')}
      ${x && x.collectief ? x.collectief.map(c => `<div class="rij"><div class="n"><div class="wie"><label><input type="checkbox" data-i="col" data-k="${E(c.id)}" ${p.collectief === c.id ? 'checked' : ''}> Collectief ${E(c.naam)}</label></div><small>${E(c.voorwaarde)} ${lnk(c.url, 'Bron')}, gecontroleerd ${E(c.peil)}</small></div></div>`).join('') : ''}</div></section>`;
    const veld = (w, z, l) => { const g = this.wensen(w).find(q => q.k === z.k); if (!g) return ''; const d = `data-w="${w}" data-k="${z.k}"`;
      return `<label><small>${E(l)}</small>${z.inv === 'keer' ? `<input type="text" inputmode="numeric" class="kort" data-i="keer" ${d} value="${g.keer || ''}" placeholder="0" aria-label="Aantal keer per jaar"> × € <input type="text" inputmode="decimal" data-i="prijs" ${d} value="${inv(g.prijs)}" placeholder="prijs" aria-label="Prijs per keer">` : `€ <input type="text" inputmode="decimal" data-i="bedrag" ${d} value="${inv(g.jaar)}" placeholder="per jaar" aria-label="Kosten per jaar">`}</label>`; };
    return huis + `<div class="g">` + ZORG.map(([groep, l]) => `<section class="k"><div class="kk"><h2>${E(groep)}</h2></div><div class="kb">${l.map(([k]) => { const z = ALLE.find(q => q.k === k);
      return `<div class="rij"><div class="n"><b>${E(z.naam)}</b>${z.uitleg && wie.some(([w]) => this.wensen(w).some(q => q.k === k)) ? `<br><small>${E(z.uitleg)}</small>` : ''}</div><div class="wie">${wie.map(([w, t]) => `<label><input type="checkbox" data-i="zorg" data-w="${w}" data-k="${k}" ${this.wensen(w).some(q => q.k === k) ? 'checked' : ''} aria-label="${E(z.naam + ', ' + t)}"><small>${E(t.replace('Volwassene ', 'Volw. '))}</small></label>`).join('')}</div>${wie.some(([w]) => this.wensen(w).some(q => q.k === k)) ? `<div class="inv">${wie.map(([w, t]) => veld(w, z, t)).join('')}</div>` : ''}</div>`; }).join('')}</div></section>`).join('') + `</div>
      <section class="k"><div class="kb"><p class="z">Vul je eigen verwachte aantallen en kosten in. Zonder bedrag telt een vinkje niet mee in de vergelijking. De € 38,40 voor fysio is het rekentarief van de MCP-bron en kun je aanpassen.</p><button class="aan" data-a="tab" data-k="vergelijk">Vergelijk de verzekeringen</button></div></section>`;
  }
  balk(b) { const t = R.som(b) || 1; return `<div class="balk" role="img" aria-label="${POST.map(([k, n]) => n + ' ' + eu(b[k])).join(', ')}">${POST.map(([k], i) => b[k] ? `<i style="flex:${b[k] / t};background:${KLEUR[i]}"></i>` : '').join('')}</div><div class="leg">${POST.map(([k, n], i) => `<span><i style="background:${KLEUR[i]}"></i>${n} ${eu(b[k])}</span>`).join('')}</div>`; }
  vVergelijk() {
    const l = this.uitk, vol = l.filter(o => o.bekend), half = l.filter(o => !o.bekend), j = this.jaar, vast = ((this.a('jaren').jaren || {})[j] || {}).begroot;
    const zonder = [...this.prof.volw.flatMap(v => v.zorg), ...(this.prof.kinderen ? this.prof.kind : [])].filter(w => { const z = ALLE.find(a => a.k === w.k); return z.inv === 'keer' ? !(w.keer && w.prijs) : !w.jaar; }).map(w => ALLE.find(a => a.k === w.k).naam);
    const kop = `<section class="k"><div class="kk"><h2>Kosten per jaar</h2><select data-i="jaar" aria-label="Verzekeringsjaar">${this.lijst.map(x => `<option ${x === j ? 'selected' : ''}>${x}</option>`).join('')}</select><small>${l.length} basispolissen, laagste totaal eerst</small></div><div class="kb">
      ${vol.length ? `<div class="tg"><div class="t" style="border-color:var(--z-ok)"><span>Laagste totaal</span><b>${eu(vol[0].tot)}</b><small>${E(vol[0].p.label)}</small></div><div class="t"><span>Per maand aan premie</span><b>${eu(Math.round((vol[0].basis + vol[0].aanvullend) / 12))}</b><small>basis en aanvullend samen</small></div><div class="t"><span>Verschil met duurste</span><b>${eu(vol[vol.length - 1].tot - vol[0].tot)}</b><small>binnen de complete polissen</small></div></div>` : ''}
      ${zonder.length ? `<div class="let" style="margin-top:12px">Nog zonder bedrag, dus niet meegeteld: ${E([...new Set(zonder)].join(', '))}.</div>` : ''}
      ${half.length ? `<div class="let" style="margin-top:12px">Van ${half.length} polissen staan de aanvullende pakketten voor ${E(j)} nog niet in de bron. Die staan onderaan en doen niet mee in de volgorde.</div>` : ''}</div></section>`;
    const kaart = (o, i) => { const s = 'vast' + o.p.id;
      return `<div class="o ${i === 0 ? 'eerst' : ''}"><div class="ok"><input type="checkbox" data-i="kies" data-k="${E(o.p.id)}" ${this.kies.includes(o.p.id) ? 'checked' : ''} aria-label="Naast elkaar zetten"><div class="n"><b>${E(o.p.label)}</b> ${E(o.p.naam)}<br><small>${E(o.p.type || 'type onbekend')}, zorgkeuze ${E(o.p.keuze || 'onbekend')}${this.extra && this.extra.ziekenhuizen ? `, ziekenhuizen met bevestigd contract: ${this.extra.ziekenhuizen.filter(z => /^Contract/.test(z.merken[o.p.vid] || '')).length} van ${this.extra.ziekenhuizen.length}` : ''}</small></div><div class="b"><b>${eu(o.tot)}</b><small>${o.bekend ? (i ? ver(o.tot - vol[0].tot) + ' per jaar' : 'laagste totaal') : 'zonder aanvullend pakket'}</small></div></div>${this.balk(o)}
      <details><summary>Dekking en bronnen</summary>${o.alle.map(a => `<p><b>${E(a.wie)}</b>: ${a.c.length ? a.c.map(c => lnk(c.url, c.naam) + ' ' + eu(this.prijs(o, a, c)) + ' p/m' + (c.peil ? ` <span class="p let1">gecontroleerd ${E(c.peil)}</span>` : '')).join(' + ') : 'geen aanvullend pakket'}${a.g.regels.map(g => `<br><small>${E(g.naam)}: kosten ${eu(g.kosten)}, vergoed ${eu(g.v)} (${E(g.st)})${g.t ? ' – ' + E(g.t) : ''}</small>`).join('')}</p>`).join('')}
      ${this.zh(o)}${o.onzeker.length ? `<div class="let"><b>Onzeker</b><ul style="margin:4px 0 0">${o.onzeker.map(t => `<li>${E(t)}</li>`).join('')}</ul></div>` : ''}${this.docs(o)}</details>
      <div class="act">${vast ? `<small>${j} staat al vast. Losmaken kan bij Jaaroverzicht.</small>` : `<button class="${this.zeker === s ? 'aan' : ''}" data-a="vast" data-k="${E(o.p.id)}">${this.zeker === s ? 'Ja, zet vast voor ' + j : 'Vastzetten voor ' + j}</button>`}</div></div>`; };
    const naast = this.kies.map(id => l.find(o => o.p.id === id)).filter(Boolean);
    const tab = naast.length > 1 ? `<section class="k"><div class="kk"><h2>Naast elkaar</h2></div><div class="kb sc"><table><thead><tr><th></th>${naast.map(o => `<th>${E(o.p.label)}<br>${E(o.p.naam)}</th>`).join('')}</tr></thead><tbody>${POST.map(([k, n]) => `<tr><th>${n}</th>${naast.map(o => `<td>${eu(o[k])}</td>`).join('')}</tr>`).join('')}<tr class="tot"><th>Totaal</th>${naast.map(o => `<td>${eu(o.tot)}</td>`).join('')}</tr><tr><th>Verschil met de eerste</th>${naast.map((o, i) => `<td>${i ? ver(o.tot - naast[0].tot) : '–'}</td>`).join('')}</tr><tr><th>Pakketten</th>${naast.map(o => `<td>${o.bekend ? o.alle.map(a => E(a.wie + ': ' + (a.c.map(c => c.naam).join(' + ') || 'geen'))).join('<br>') : 'ONBEKEND'}</td>`).join('')}</tr><tr><th>Niet-gecontracteerd ziekenhuis</th>${naast.map(o => `<td>${o.p.ng == null ? 'ONBEKEND' : o.p.ng + '%'}</td>`).join('')}</tr></tbody></table></div></section>` : '';
    return kop + tab + `<section class="k"><div class="kk"><h2>Vergelijking</h2><small>Vink er 2 of 3 aan om ze naast elkaar te zetten</small></div><div class="kb">${vol.slice(0, this.meer).map(kaart).join('') || '<p>Geen polis met volledige gegevens gevonden.</p>'}${vol.length > this.meer ? `<button data-a="meer">Toon meer (${vol.length - this.meer})</button>` : ''}</div></section>` +
      (half.length ? `<section class="k"><div class="kb"><details><summary>${half.length} polissen zonder pakketgegevens voor ${E(j)}</summary>${half.map((o, i) => kaart(o, i + 1)).join('')}</details></div></section>` : '');
  }
  bronnen(p) { const j = this.d.jaren[this.jaar]; return (p.bron || []).map(i => j.bronnen[i]).filter(Boolean); }
  docs(o) {
    const c = ((this.d.jaren[this.jaar].controle || {}).per || {})[o.p.id], jr = this.d.jaren[this.jaar];
    const rij = (n, p) => `<br><small>${E(n)}: ${this.bronnen(p).map(b => lnk(b.url, b.titel) + (b.datum ? ' (' + E(b.datum) + ')' : '')).join(', ') || lnk(p.url, 'officiële pagina') + (p.peil ? ' (' + E(p.peil) + ')' : '')}</small>`;
    return `<p style="margin-top:8px"><b>Polisvoorwaarden en bronnen</b>${rij(o.p.naam, o.p)}${[...new Set(o.alle.flatMap(a => a.c))].map(k => rij(k.naam, k)).join('')}</p>
      <p class="z">Basispremie zonder vrijwillig eigen risico ${eu(o.p.er['0'])} per maand, opgehaald ${tijd(jr.opgehaald)}. Tweede bron: ${!c || c.st === 'niet gevonden' ? 'deze polis staat er niet in' : c.st === 'gelijk' ? '<span class="p ok1">zelfde premie</span>' : `<span class="p let1">andere premie: ${eu(c.cent)}</span>`}${c && c.op ? ', gecontroleerd ' + E(c.op) : ''}.</p>`;
  }
  zh(o) { const x = this.extra; if (!x || !x.ziekenhuizen) return '';
    return '<p><b>Ziekenhuizen</b>' + x.ziekenhuizen.map(z => { const s = z.merken[o.p.vid]; return `<br><small>${E(z.naam)}: ${E(s || z.standaard || 'ONBEKEND, niet in bron')} (${lnk(z.url, 'bron')}, ${E(z.peil)})</small>`; }).join('') + '</p>'; }
  vJaren() {
    const d = this.a('jaren').jaren || {}, js = Object.keys(d).sort(), nu = new Date().getFullYear(), g = r => r.werkelijk || r.begroot, mx = Math.max(1, ...js.flatMap(j => [d[j].begroot, d[j].werkelijk].filter(Boolean).map(R.som)));
    const st = (b, t) => `<div style="margin:6px 0"><div style="display:flex;justify-content:space-between"><small>${t}</small><b>${eu(R.som(b))}</b></div><div class="balk" style="width:${Math.max(4, R.som(b) / mx * 100)}%;margin:4px 0">${POST.map(([k], i) => b[k] ? `<i style="flex:${b[k]};background:${KLEUR[i]}"></i>` : '').join('')}</div></div>`;
    const rij = js.map((j, i) => { const r = d[j], v = i ? g(d[js[i - 1]]) : null; return `<div class="o ${+j === nu ? 'eerst' : ''}"><div class="ok"><div class="n"><b style="font-size:17px">${j}</b> ${r.begroot ? '<span class="p ok1">vastgezet</span>' : ''} <small>${+j < nu ? 'afgelopen jaar' : +j === nu ? 'dit jaar' : 'komend jaar'}</small></div>${v ? `<div class="b"><small>ten opzichte van ${js[i - 1]}</small><b>${ver(R.som(g(r)) - R.som(v))}</b></div>` : ''}</div>
      ${r.begroot ? st(r.begroot, 'Verwacht bij vastzetten') : ''}${r.werkelijk ? st(r.werkelijk, 'Werkelijk, eigen opgave') : ''}${r.begroot && r.werkelijk ? `<small>Werkelijk min verwacht: ${ver(R.som(r.werkelijk) - R.som(r.begroot))}</small>` : ''}
      <p style="margin-top:6px"><small>${E(r.keuze || r.omschrijving || '')}</small></p>${r.begroot ? `${this.vVast(j, r)}<details><summary>Herkomst</summary><p class="z">Vastgezet op ${tijd(r.vastgezet)}, dataset ${E(r.dataset || 'onbekend')}</p><ul>${(r.bronnen || []).map(b => `<li>${lnk(b.u, b.t)} <small>${E(b.d)}</small></li>`).join('')}</ul>${(r.onzeker || []).length ? `<div class="let"><b>Onzeker bij vastzetten</b><ul style="margin:4px 0 0">${r.onzeker.map(t => `<li>${E(t)}</li>`).join('')}</ul></div>` : ''}</details>` : ''}
      <div class="act"><button data-a="echt" data-k="${j}">${r.werkelijk ? 'Werkelijke kosten wijzigen' : 'Werkelijke kosten invullen'}</button>${r.begroot ? `<button class="${this.zeker === 'los' + j ? 'aan' : ''}" data-a="los" data-k="${j}">${this.zeker === 'los' + j ? 'Ja, maak ' + j + ' los' : 'Losmaken'}</button>` : ''}</div>${this.bew === j ? this.form(j, r) : ''}</div>`; }).join('');
    const a = js.includes(this.ja) ? this.ja : (this.ja = js[js.length - 2]), b = js.includes(this.jb) ? this.jb : (this.jb = js[js.length - 1]);
    const jk = (i, v) => `<select data-i="${i}" aria-label="Jaar">${js.map(j => `<option ${j === v ? 'selected' : ''}>${j}</option>`).join('')}</select>`;
    let verg = '';
    if (js.length > 1) { const x = g(d[a]), y = g(d[b]), pid = d[b].polisId || d[a].polisId, ok = a !== b && this.lijst.includes(a) && this.lijst.includes(b) && pid;
      verg = `<section class="k"><div class="kk"><h2>Jaren vergelijken</h2>${jk('ja', a)} met ${jk('jb', b)}</div><div class="kb sc"><table><thead><tr><th></th><th>${a}<br>${d[a].werkelijk ? 'werkelijk' : 'verwacht'}</th><th>${b}<br>${d[b].werkelijk ? 'werkelijk' : 'verwacht'}</th><th>Verschil</th></tr></thead><tbody>${POST.map(([k, n]) => `<tr><th>${n}</th><td>${eu(x[k])}</td><td>${eu(y[k])}</td><td>${x[k] == null || y[k] == null ? '–' : ver(y[k] - x[k])}</td></tr>`).join('')}<tr class="tot"><th>Totaal</th><td>${eu(R.som(x))}</td><td>${eu(R.som(y))}</td><td>${ver(R.som(y) - R.som(x))}</td></tr></tbody></table>${((m) => m.length ? `<div class="let" style="margin-top:10px">Niet volledig te vergelijken. Niet ingevuld: ${E(m.join('; '))}.</div>` : '')([[a, x], [b, y]].map(([j, q]) => [j, POST.filter(([k]) => q[k] == null).map(([, n]) => n.toLowerCase())]).filter(q => q[1].length).map(([j, l]) => j + ': ' + l.join(', ')))}
      ${ok ? `<div class="act"><button data-a="polis" data-k="${E(pid)}">Wat verandert er aan de polis?</button></div>${this.vPolis()}` : ''}</div></section>`; }
    return `<section class="k"><div class="kk"><h2>Kosten per jaar</h2><small class="leg">${POST.map(([, n], i) => `<span><i style="background:${KLEUR[i]}"></i>${n}</span>`).join('')}</small></div><div class="kb">${rij || '<p>Er staat nog geen jaar vast. Zet bij Vergelijken een keuze vast, of vul hieronder een oud jaar in.</p>'}<div class="act"><button data-a="echt" data-k="nieuw">Ander jaar invullen</button></div>${this.bew === 'nieuw' ? this.form('', {}) : ''}</div></section>${verg}`;
  }
  vVast(j, r) {
    const vw = r.voorwaarden; return `${(r.delen || []).length ? `<details><summary>Premie per polis en pakket</summary><div class="sc"><table><thead><tr><th>Onderdeel</th><th>Per maand</th></tr></thead><tbody>${r.delen.map(x => `<tr><th>${E(x.wie)}<br><small>${E(x.wat)}</small></th><td>${eu(x.cent)}</td></tr>`).join('')}</tbody></table></div></details>` : ''}
      <details><summary>Polisvoorwaarden${vw ? ` (${vw.filter(x => x.bestand).length} van ${vw.length} bewaard)` : ''}</summary>${vw ? `<ul>${vw.map(x => `<li>${lnk(x.url, x.titel)} <small>${E([...new Set(x.bij)].join(', '))}. ${x.bestand ? `Kopie op de NAS: voorwaarden/${E(j)}/${E(x.bestand)}, ${E(x.soort)}, bewaard ${tijd(x.bewaard)}` : 'Niet bewaard: ' + E(x.fout)}</small></li>`).join('')}</ul>` : '<p class="z">De NAS haalt de documenten op.</p>'}</details>`;
  }
  vPolis() { const p = this.polis; if (!p) return ''; if (p.bezig) return '<p class="z" style="margin-top:10px">Live ophalen via MCP…</p>'; if (!p.ok) return '';
    const v = p.data.verschillen || []; return `<div style="margin-top:12px"><h3>${E(p.data.naam)}: ${v.length} verschillen</h3><ul>${v.slice(0, 40).map(x => `<li>${E(x.omschrijving)}</li>`).join('')}</ul><small>MCP-tool vergelijk_jaren, dataset ${E(p.dataset)}. ${(p.bronnen || []).filter(b => b.url).map(b => lnk(b.url, b.titel || 'bron') + (b.datum ? ' (' + E(b.datum) + ')' : '')).join(', ')}</small></div>`; }
  form(j, r) { const w = r.werkelijk || {}; return `<div class="let" style="margin-top:12px;border-color:var(--z-rand);background:#101820"><div class="inv"><label><small>Jaar</small><input type="text" class="kort" inputmode="numeric" id="w-jaar" value="${j}" ${j ? 'readonly' : ''}></label>${POST.map(([k, n]) => `<label><small>${n}</small>€ <input type="text" inputmode="decimal" id="w-${k}" value="${w[k] == null ? '' : inv(w[k]) || '0'}"></label>`).join('')}<label style="flex:1 1 220px"><small>Polis</small><input type="text" id="w-oms" style="width:100%;text-align:left" maxlength="200" value="${E(r.omschrijving || '')}"></label></div><p class="z" style="margin-top:8px">Bedragen voor het hele huishouden, over het hele jaar. Je vindt ze op je jaaroverzicht van de verzekeraar.</p><div class="act"><button class="aan" data-a="bewaar">Opslaan</button></div></div>`; }
  vHistorie() {
    const js = this.lijst, vz = new Map(); for (const j of js) for (const p of this.d.jaren[j].basis) vz.set(p.vid, p.label);
    const l = [...vz].sort((a, b) => a[1].localeCompare(b[1], 'nl')), v = vz.has(this.hv) ? this.hv : (this.hv = (this.uitk[0] || { p: { vid: l[0][0] } }).p.vid);
    const tab = (soort, titel, prijs) => { const m = new Map(); for (const j of js) for (const p of this.d.jaren[j][soort]) if (p.vid === v) { let k = soort === 'basis' ? p.id.replace(/^\d{4}-/, '') : R.pakket(p); while (m.has(k) && m.get(k)[j]) k += '|'; if (!m.has(k)) m.set(k, {}); m.get(k)[j] = p; }
      const rij = [...m.values()].sort((a, b) => (prijs(a[js[js.length - 1]]) ?? 1e9) - (prijs(b[js[js.length - 1]]) ?? 1e9));
      return `<h3 style="margin-top:14px">${titel}</h3>${rij.length ? `<div class="sc"><table><thead><tr><th>Per maand</th>${js.map(j => `<th>${j}</th>`).join('')}<th>Verschil laatste jaar</th></tr></thead><tbody>${rij.map(r => { const a = prijs(r[js[js.length - 2]]), b = prijs(r[js[js.length - 1]]), n = r[js[js.length - 1]] || r[js.filter(j => r[j]).pop()];
        return `<tr><th>${E(n.naam)}${n.dicht ? '<br><small>niet meer af te sluiten</small>' : n.groep ? `<br><small>${E(n.groep)}</small>` : ''}</th>${js.map(j => { const p = r[j]; if (!p) return '<td><small>ONBEKEND, niet in bron</small></td>'; const d = (p.bron || []).map(i => this.d.jaren[j].bronnen[i]).filter(Boolean)[0]; return `<td>${prijs(p) == null ? 'ONBEKEND' : eu(prijs(p))}<br><small>${lnk(d ? d.url : p.url, soort === 'basis' ? 'voorwaarden' : 'bron')}${p.peil ? ', ' + E(p.peil) : ''}</small></td>`; }).join('')}<td>${a == null || b == null ? '–' : ver(b - a)}</td></tr>`; }).join('')}</tbody></table></div>` : '<p class="z">ONBEKEND: niet in MCP-bron.</p>'}`; };
    const w = Object.entries(this.d.wijzigingen || {}).sort((a, b) => b[1][b[1].length - 1].d.localeCompare(a[1][a[1].length - 1].d));
    return `<section class="k"><div class="kk"><h2>Premies en voorwaarden per jaar</h2><select data-i="hv" aria-label="Verzekeraar">${l.map(([k, n]) => `<option value="${E(k)}" ${k === v ? 'selected' : ''}>${E(n)}</option>`).join('')}</select></div><div class="kb">${tab('basis', 'Basisverzekering, zonder vrijwillig eigen risico', p => p && p.er['0'])}${tab('aanvullend', 'Aanvullende pakketten, prijs voor een volwassene van 40', p => p && p.cent)}
      <p class="z" style="margin-top:12px">De historie begint bij ${E(js[0])}: oudere jaren geeft de bron niet. Aanvullende pakketten staan op naam naast elkaar; heeft een pakket een nieuwe naam, dan is het een aparte regel. Elk jaar dat hier staat blijft op je NAS bewaard, ook als de bron het later weghaalt. Oudere eigen kosten vul je in bij Jaaroverzicht.</p></div></section>
      <section class="k"><div class="kk"><h2>Wijzigingen sinds de eerste meting</h2></div><div class="kb">${w.length ? `<ul>${w.slice(0, 60).map(([k, r]) => { const a = r[r.length - 2], b = r[r.length - 1]; return `<li>${E(k)}, ${E(b.d)}: ${a.c !== b.c ? eu(a.c) + ' naar ' + eu(b.c) : 'zelfde premie'}${a.v !== b.v ? ', dekking gewijzigd' : ''}</li>`; }).join('')}</ul>` : '<p>Nog niets veranderd.</p>'}</div></section>`;
  }
  vAgent() {
    const s = this.st.ai, x = s ? s.attributes : {}, P = '/ui-live/ai-supervisor-zorg';
    if (!s) return `<section class="k"><div class="kk"><h2>AI-agent Zorg</h2></div><div class="kb"><div class="let">De zorgagent is nog niet ingebouwd in de AI-supervisor (sensor.ai_zorg_stand ontbreekt). De vergelijking, de historie en het vastzetten werken zonder agent.</div></div></section>`;
    const w = (this._h.states['sensor.ai_zorg_wil'] || {}), ad = (w.attributes || {}).eerste;
    return `<section class="k"><div class="kk"><h2>AI-agent Zorg</h2><small>Zelfde functies als de andere agents</small></div><div class="kb"><div class="tg"><div class="t"><span>Stand</span><b>${E(s.state)}</b><small>${E(x.stand || '')}</small></div><div class="t"><span>Adviezen</span><b>${E(w.state || 'onbekend')}</b><small>${E(ad || '')}</small></div><div class="t"><span>Gegevens</span><b>${E(x.gegevens || 'onbekend')}</b><small>laatste ronde ${tijd(x.laatste)}</small></div></div>
      ${x.samenvatting ? `<p style="margin-top:12px">${E(x.samenvatting)}</p>` : ''}<div class="act">${[['', 'Overzicht'], ['-console', 'Vraag stellen'], ['-adviezen', 'Adviezen'], ['-analyse', 'Analyse'], ['-audit', 'Audit'], ['-kosten', 'Kosten'], ['-logboek', 'Logboek'], ['-beheer', 'Beheer']].map(([k, n]) => `<button data-a="ga" data-k="${P + k}">${n}</button>`).join('')}</div></div></section>`;
  }
  vBron() {
    const b = this.d, x = b.extra, js = this.lijst;
    return `<section class="k"><div class="kk"><h2>Live via MCP</h2><button data-a="ververs" style="margin-left:auto">Nu ophalen</button></div><div class="kb"><p>Bron: ${E(b.bron)}<br>Laatst gecontroleerd: <b>${b.opgehaald ? tijd(b.opgehaald) : 'controle loopt nu'}</b>. De NAS kijkt elke 6 uur en haalt een jaar opnieuw op zodra de bron een nieuwe versie heeft.</p>
      <div class="sc"><table><thead><tr><th>Jaar</th><th>Dataset</th><th>Opgehaald</th><th>Basispolissen</th><th>Pakketten via MCP</th><th>Pakketten via officiële site</th><th>Merken zonder pakketten</th></tr></thead><tbody>${js.map(j => { const d = b.jaren[j], met = new Set(d.aanvullend.map(p => p.vid)); return `<tr><th>${j}${d.live ? '' : '<br><small>archief</small>'}</th><td>${E(d.dataset)}</td><td>${tijd(d.opgehaald)}</td><td>${d.basis.length}</td><td>${d.aanvullend.filter(p => !p.peil).length}</td><td>${d.aanvullend.filter(p => p.peil).length}</td><td>${new Set(d.basis.filter(p => !met.has(p.vid)).map(p => p.vid)).size}</td></tr>`; }).join('')}</tbody></table></div>
      ${js.map(j => { const d = b.jaren[j], w = d.wet, met = new Set(d.aanvullend.map(p => p.vid)), zonder = [...new Set(d.basis.filter(p => !met.has(p.vid)).map(p => p.label))].sort(), c = d.controle; const n = s => Object.values(c.per).filter(q => q.st === s).length;
        return `<p style="margin-top:12px"><b>${j}</b>: verplicht eigen risico ${eu(w.er)} (${E(w.status || 'status onbekend')}), ${lnk(w.url, 'overheidsbron')} van ${E(w.datum)}.${zonder.length ? `<br><small>Pakketten ONBEKEND voor: ${E(zonder.join(', '))}</small>` : ''}<br><small>Controle met tweede bron: ${!c ? 'niet beschikbaar voor dit jaar' : c.fout ? 'mislukt, ' + E(c.fout) : `${n('gelijk')} premies gelijk, ${n('verschil')} anders, ${n('niet gevonden')} niet te vinden (${lnk('https://zorgkieswijzer.nl/zorgpremies-data/', 'zorgkieswijzer.nl')})${c.alleen_daar.length ? '. Alleen in de tweede bron: ' + E(c.alleen_daar.join(', ')) : ''}`}</small></p><details><summary>Documenten ${j} (${d.bronnen.length})</summary><ul>${d.bronnen.map(q => `<li>${lnk(q.url, q.titel)} <small>${E(q.datum || q.versie || '')}</small></li>`).join('')}</ul></details>`; }).join('')}</div></section>
      ${js.map(j => { const h = b.jaren[j].aanvullend.filter(p => p.peil); return h.length ? `<section class="k"><div class="kk"><h2>Van de officiële site, ${j}</h2><small>Eenmalig gelezen, niet live</small></div><div class="kb"><p class="z">Deze merken staan niet met pakketten in de MCP-bron. Zodra dat wel zo is, vervangt de MCP-bron deze gegevens.</p>${[...new Set(h.map(p => p.label))].map(l => { const m = h.filter(p => p.label === l); return `<details><summary>${E(l)} (${m.length})</summary><ul>${m.map(p => `<li>${lnk(p.url, p.naam)} ${eu(p.cent)} <small>“${E(p.citaat)}”, gelezen ${E(p.peil)}</small></li>`).join('')}</ul></details>`; }).join('')}</div></section>` : ''; }).join('')}
      ${x ? `<section class="k"><div class="kk"><h2>Met de hand gecontroleerd</h2><small>Niet live, voor ${E(x.jaar)}</small></div><div class="kb"><ul>${[...(x.collectief || []).map(c => ['Collectief ' + c.naam, c]), ...(x.ziekenhuizen || []).map(c => [c.naam, c])].map(([t, c]) => `<li>${lnk(c.url, t)} <small>gecontroleerd ${E(c.peil)}</small></li>`).join('')}</ul></div></section>` : ''}
      <section class="k"><div class="kk"><h2>Zo wordt gerekend</h2></div><div class="kb"><p>Premie basis + premie aanvullend + eigen risico + zorg die je zelf betaalt, voor het hele huishouden en het hele jaar.</p><ul><li>Per volwassene wordt het voordeligste pakket van dezelfde verzekeraar gezocht. Kinderen gaan mee op het pakket van een ouder.</li><li>Een vergoeding per 2 of 3 jaar telt voor de helft of een derde per jaar.</li><li>Pakketten die alleen via een werkgever of gemeente te krijgen zijn, of niet meer verkocht worden, doen niet mee. Ze staan wel bij Historie.</li><li>Noemt de bron geen maximum, of geldt een bedrag voor de hele looptijd, dan telt de vergoeding als € 0 en staat er een melding bij.</li><li>Aangenomen is dat je naar gecontracteerde zorgverleners gaat.</li></ul><p class="z">Dit is informatie, geen advies. Controleer de polisvoorwaarden voordat je overstapt.</p></div></section>`;
  }
  teken() {
    const b = this.a('data'), s = this.shadowRoot, f = s.activeElement, oud = f && f.dataset && f.dataset.i ? `[data-i="${f.dataset.i}"]${f.dataset.w ? `[data-w="${f.dataset.w}"]` : ''}${f.dataset.k ? `[data-k="${CSS_esc(f.dataset.k)}"]` : ''}` : f && f.id ? '#' + f.id : null;
    const bew = {}; s.querySelectorAll('[id^="w-"]').forEach(i => { bew[i.id] = i.value; });
    const open = [...s.querySelectorAll('details')].map(d => d.open), zelfde = this.vt === this.tab;
    const er = !!this.d && this.lijst.length, oudU = b.opgehaald ? (Date.now() - new Date(b.opgehaald)) / 36e5 : null; let h = '';
    if (!er) h = `<section class="k"><div class="kb"><div class="let">${this.st.data ? (this.pakfout ? E(this.pakfout) : b.fout ? 'Ophalen is mislukt: ' + E(b.fout) : 'De NAS haalt de gegevens op. Dit duurt een paar minuten.') : 'De Zorg-dienst op de NAS is nog niet verbonden: sensor.zorg_data ontbreekt.'}</div></div></section>`;
    else h = { keuze: () => this.vKeuze(), vergelijk: () => this.vVergelijk(), jaren: () => this.vJaren(), historie: () => this.vHistorie(), agent: () => this.vAgent(), bron: () => this.vBron() }[this.tab]();
    s.innerHTML = `<style>${CSS}</style><div class="w"><section class="k"><div class="kk"><h2>Zorgverzekering</h2><small>${er ? b.opgehaald ? `Live via MCP, opgehaald ${tijd(b.opgehaald)}` : 'Bewaarde gegevens, controle bij de bron loopt' : ''}</small></div><div class="kb"><div class="tabs" role="tablist">${TABS.map(([k, n]) => `<button role="tab" aria-selected="${this.tab === k}" class="${this.tab === k ? 'aan' : ''}" data-a="tab" data-k="${k}">${n}</button>`).join('')}</div>
      ${er && (b.fout || oudU > 24) ? `<div class="let" style="margin-top:12px">De laatste ophaalronde lukte niet. Je ziet de gegevens van ${tijd(b.opgehaald)}.</div>` : ''}</div></section>${h}${this.mel ? `<div class="let mel ${this.mel[0]}" role="status">${E(this.mel[1])} <button data-a="sluit" style="float:right;min-height:30px;padding:2px 10px">Sluit</button></div>` : ''}</div>`;
    if (zelfde) { s.querySelectorAll('details').forEach((d, i) => { if (open[i]) d.open = true; }); for (const k in bew) { const i = s.getElementById(k); if (i && !i.readOnly) i.value = bew[k]; } }
    this.vt = this.tab; if (oud) { const n = s.querySelector(oud); if (n) { n.focus({ preventScroll: true }); } }
  }
}
const CSS_esc = x => window.CSS && CSS.escape ? window.CSS.escape(x) : x;
if (!customElements.get('ui-zorg')) customElements.define('ui-zorg', UiZorg);
})();
