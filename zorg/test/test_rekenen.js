// node --test zorg/test/test_rekenen.js
const { test } = require('node:test'); const a = require('node:assert/strict');
const R = require('../ui_live/ui-zorg.js');
const d = (c, x = {}) => ({ c, n: null, max: null, pct: null, keer: null, per: 'kalenderjaar', met: [], stapel: false, t: '', ...x });
const pk = (id, cent, dek, x = {}) => ({ id, naam: id, vid: 'v', label: 'V', soort: 'aanvullend', cent, kind: 0, accept: 'geen', wacht: 0, dek, ...x });
const er = { 0: 15000, 100: 14900, 200: 14800, 300: 14700, 400: 14600, 500: 14500 };
const jaar = { basis: [{ id: 'b1', naam: 'B1', vid: 'v', label: 'V', er }, { id: 'b2', naam: 'B2', vid: 'v', label: 'V', er: { ...er, 0: 15100 } }, { id: 'b3', naam: 'B3', vid: 'leeg', label: 'Leeg', er }], wet: { er: 40000 } };
const prof = (zorg = [], x = {}) => ({ volw: [{ er: '0', erop: false, zorg }], kinderen: 0, kind: [], ...x });
const fysio = { k: 'fysio', keer: 9, prijs: 3840 };

test('fysio: aantal is het maximum', () => { const r = R.vergoed([pk('p', 1, [d('fysio', { n: 6 })])], [fysio]); a.equal(r.regels[0].v, 6 * 3840); a.equal(r.over, 3 * 3840); });
test('geen maximum in de bron telt niet als onbeperkt', () => { for (const per of ['kalenderjaar', 'looptijd']) { const r = R.vergoed([pk('p', 1, [d('fysio', { per, t: 'Alleen gecontracteerd' })])], [fysio]); a.equal(r.regels[0].v, 0); a.equal(r.regels[0].st, 'onduidelijk'); } });
test('volledig vergoed telt wel', () => a.equal(R.vergoed([pk('p', 1, [d('fysio', { t: 'Volledig vergoed' })])], [fysio]).over, 0));
test('bril: bedrag per 3 jaar telt voor een derde', () => a.equal(R.vergoed([pk('p', 1, [d('bril_lenzen', { max: 15000, per: '3jaar' })])], [{ k: 'bril', jaar: 10000 }]).regels[0].v, 5000));
test('gedeeld budget wordt maar één keer gebruikt', () => { const r = R.vergoed([pk('p', 1, [d('fysio', { n: 10, met: ['oefentherapie'] }), d('oefentherapie', { n: 10, met: ['fysio'] })])], [fysio, { k: 'oefen', keer: 9, prijs: 3840 }]); a.deepEqual(r.regels.map(x => x.v), [9 * 3840, 3840]); });
test('chiropractie en alternatief delen dezelfde pot', () => { const p = pk('p', 1, [d('alternatieve_geneeswijzen', { max: 20000, keer: 4000 })]); const r = R.vergoed([p], [{ k: 'chiro', keer: 4, prijs: 5000 }, { k: 'alt', keer: 4, prijs: 5000 }]); a.deepEqual(r.regels.map(x => x.v), [16000, 4000]); });
test('vergoeding is nooit hoger dan de kosten', () => a.equal(R.vergoed([pk('p', 1, [d('bril_lenzen', { max: 99999 })])], [{ k: 'bril', jaar: 100 }]).regels[0].v, 100));
test('niet ingevoerde categorie van officiële site is onbekend, uitgesloten is dat niet', () => { a.equal(R.vergoed([pk('p', 1, [], { deels: true })], [{ k: 'bril', jaar: 100 }]).regels[0].st, 'onbekend'); a.equal(R.vergoed([pk('p', 1, [], { deels: true, niet: ['bril_lenzen'] })], [{ k: 'bril', jaar: 100 }]).regels[0].st, 'niet genoemd'); });
test('pakket wordt alleen gekozen als het loont', () => { const p = [pk('duur', 5000, [d('fysio', { n: 9 })])]; a.equal(R.bereken(jaar, p, prof([fysio]), null)[0].aanvullend, 0); p[0].cent = 1000; const o = R.bereken(jaar, p, prof([fysio]), null)[0]; a.equal(o.aanvullend, 12000); a.equal(o.tot, 15000 * 12 + 12000); });
test('pakket hoort alleen bij toegestane basispolis', () => { const u = R.bereken(jaar, [pk('p', 1000, [d('fysio', { n: 9 })], { bij: ['b2'] })], prof([fysio]), null); a.equal(u.find(o => o.p.id === 'b1').aanvullend, 0); a.equal(u.find(o => o.p.id === 'b2').aanvullend, 12000); });
test('verzekeraar zonder pakketgegevens is niet volledig', () => { const o = R.bereken(jaar, [pk('p', 1, [d('fysio', { n: 9 })])], prof([fysio]), null).find(x => x.p.id === 'b3'); a.equal(o.bekend, false); a.match(o.onzeker[0], /ONBEKEND/); });
test('eigen risico telt alleen mee als het opgaat, met vrijwillig deel', () => { const p = prof(); a.equal(R.bereken(jaar, [], p, null)[0].eigenrisico, 0); p.volw[0] = { er: '500', erop: true, zorg: [] }; a.equal(R.bereken(jaar, [], p, null)[0].eigenrisico, 90000); });
test('kind gaat gratis mee op pakket van ouder, niet op een pakket dat niemand heeft', () => { const p = [pk('p', 1000, [d('orthodontie_kind', { max: 100000 })])]; const z = { kinderen: 2, kind: [{ k: 'beugelk', jaar: 1000 }] }; a.equal(R.bereken(jaar, p, prof([], z), null)[0].zelf, 2000); const m = R.bereken(jaar, [pk('p', 1000, [d('orthodontie_kind', { max: 100000 })])], prof([], { kinderen: 2, kind: [{ k: 'beugelk', jaar: 90000 }] }), null)[0]; a.equal(m.aanvullend, 12000); a.equal(m.zelf, 0); });
test('collectiefkorting alleen op genoemde pakketten', () => { const x = { collectief: [{ id: 'c', naam: 'C', korting: { p: 10 } }] }; const o = R.bereken(jaar, [pk('p', 1000, [d('fysio', { n: 9 })])], prof([fysio], { collectief: 'c' }), x)[0]; a.equal(o.aanvullend, 900 * 12); a.equal(o.basis, 180000); });
test('verschil met tweede bron wordt gemeld', () => { const o = R.bereken({ ...jaar, controle: { per: { b1: { st: 'verschil', cent: 1 } } } }, [], prof(), null).find(x => x.p.id === 'b1'); a.match(o.onzeker.join(), /Tweede bron/); });
test('combinatiepakket niet naast los tandpakket', () => { a.equal(R.combis([pk('c', 1, [], { soort: 'combinatie' }), pk('t', 1, [], { soort: 'tand' })]).length, 3); });
test('groepspakket en gesloten pakket worden nooit gekozen', () => { for (const x of [{ groep: 'x' }, { dicht: true }]) a.equal(R.bereken(jaar, [pk('p', 1, [d('fysio', { n: 9 })], x)], prof([fysio]), null)[0].aanvullend, 0); });
