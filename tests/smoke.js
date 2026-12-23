// Smoke tests: npm test (or npm test -- zoom files, to run only the tests with those words).
// Needs Node 22+ and Chrome; nothing to install.
import assert from 'node:assert/strict';
import { launch, sleep } from './browser.js';

const near = (a, b, by, what) => assert.ok(Math.abs(a - b) <= by, `${what}: ${a}, expected about ${b}`);
const hidden = `(() => { const m = document.querySelector('#mid'); return m.scrollWidth - m.clientWidth; })()`;
const tab = (p, name) => p.click(`#cats [data-cat="${name}"]`);
const act = (p, name) => p.click(`#panel [data-act="${name}"]`);
const value = (p, key) => p.run(`document.querySelector('[data-val="${key}"] .num').textContent`);
const set = (p, o) => p.run(`Object.assign(quantelish.state, ${JSON.stringify(o)}); void 0`);
const modal = (p) => p.until(`document.querySelector('#modal').classList.contains('show')`, 'a dialog');
const answer = async (p, m) => { await modal(p); await p.click(`#modal [data-m="${m}"]`); };
const files = (p) => p.run(`[...document.querySelectorAll('.files button span')].map((e) => e.textContent)`);
const BLUE = { r: 40, g: 72, b: 200 }, YELLOW = { r: 244, g: 208, b: 48 };
// Remember the picture as it looks now (on white paper); later, ask how far it is from that.
// Canvases round see-through edge pixels by a level or two, so `same` allows for that.
const SEEN = `(() => { const d = quantelish.doc, c = d.flatten().getContext('2d'); return c.getImageData(0, 0, d.w, d.h).data; })()`;
const remember = (p) => p.run(`(window.seen ??= []).push(${SEEN}) - 1`);
const differs = (p, i) => p.run(`(() => { const a = seen[${i}], b = ${SEEN}; let most = 0, count = 0; for (let k = 0; k < a.length; k++) { const d = Math.abs(a[k] - b[k]); if (d > most) most = d; if (d > 2) count++; } return { most, count }; })()`);
const same = async (p, i, what) => { const d = await differs(p, i); assert.ok(d.count === 0, `${what}: ${d.count} values differ, by up to ${d.most}`); };
const pixel = (p, x, y) => p.run(`[...quantelish.doc.bctx.getImageData(${x}, ${y}, 1, 1).data]`);
// a stroke made straight on the engine, in picture pixels
const stroke = (p, tool, colour, pts, more = {}) => p.run(`(() => { const d = quantelish.doc, pts = ${JSON.stringify(pts)}.map(([x, y]) => ({ x, y, pressure: 1 }));
  d.beginStroke({ tool: '${tool}', colour: ${JSON.stringify(colour)}, size: 60, softness: 0.2, opacity: 1, ...${JSON.stringify(more)} }, pts[0]);
  pts.slice(1).forEach((q) => d.strokeTo(q)); d.endStroke(); })()`);
const save = async (p) => { const n = await p.run('quantelish.file?.count || 0'); await act(p, 'save'); if (!n) await answer(p, 'ok'); await p.until(`quantelish.file?.count === ${n + 1} && !quantelish.doc.meta.dirty`, 'the save'); };

const tests = {
  async 'every tool paints, and undo and redo are exact'(p) {
    await stroke(p, 'paint', BLUE, [[200, 400], [2400, 400]]);
    let n = await remember(p);
    for (const tool of ['paint', 'airbrush', 'chalk', 'pencil', 'tint', 'smudge', 'restore', 'eraser']) for (const pigment of [false, true]) {
      await stroke(p, tool, YELLOW, [[300 + (n + 1) * 110, 250], [340 + (n + 1) * 110, 560]], { pigment });
      assert.ok((await differs(p, n)).count > 100, `${tool} changed nothing`);
      n = await remember(p);
    }
    for (let i = n - 1; i >= 0; i--) { await p.run('quantelish.doc.undo()'); await same(p, i, `undo to step ${i}`); }
    for (let i = 1; i <= n; i++) { await p.run('quantelish.doc.redo()'); await same(p, i, `redo to step ${i}`); }
  },

  async 'digital covers, pigment mixes, paper stays paper'(p) {
    for (const [pigment, y] of [[false, 300], [true, 600]]) {
      await stroke(p, 'paint', BLUE, [[200, y], [1000, y]]);
      await stroke(p, 'paint', YELLOW, [[600, y - 100], [600, y + 100]], { pigment });
      const [r, g, b] = await pixel(p, 600, y), paper = await pixel(p, 600, y - 90);
      assert.deepEqual(paper.slice(0, 3), [244, 208, 48], 'full colour on paper');
      if (pigment) assert.ok(g > r + 20 && g > b + 20, `blue and yellow pigment make green, got ${[r, g, b]}`);
      else assert.deepEqual([r, g, b], [244, 208, 48]);
    }
    await stroke(p, 'eraser', BLUE, [[300, 250], [300, 650]]);
    assert.equal((await pixel(p, 300, 300))[3], 0, 'the eraser leaves bare paper');
  },

  async 'smudge drags smoothly, and survives losing the graphics chip'(p) {
    assert.ok(await p.run(`import('/js/gpu.js').then((m) => !!m.gpu())`), 'this Chrome has WebGL 2');
    const scene = async (gpu, pigment) => {
      await p.run(`(() => { const d = quantelish.doc, g = d.bctx; d.useGpu = ${gpu}; g.clearRect(0, 0, d.w, d.h); g.fillStyle = 'rgb(40,72,200)'; g.fillRect(200, 200, 500, 900); g.fillStyle = 'rgb(244,208,48)'; g.fillRect(700, 200, 500, 900); })()`);
      await stroke(p, 'smudge', BLUE, [[500, 400], [900, 450], [600, 600], [1300, 700], [1300, 150], [3, 3]], { size: 160, softness: 0.5, pigment });
      return remember(p);
    };
    for (const pigment of [false, true]) {
      const cpu = await scene(false, pigment); await scene(true, pigment); const d = await p.run(`(() => { const a = seen[${cpu}], b = seen[${cpu} + 1]; let most = 0, sum = 0; for (let k = 0; k < a.length; k++) { const e = Math.abs(a[k] - b[k]); sum += e; if (e > most) most = e; } return { most, mean: sum / a.length }; })()`);
      assert.ok(d.mean < 2, `with and without the chip look alike, pigment ${pigment}: ${JSON.stringify(d)}`);
    }
    // drag two thin lines sideways: the trail must fade evenly, with no row of ghosts
    for (const [size, gpu, most] of [[60, true, 2.5], [158, true, 1.5], [400, true, 1.5]]) {
      await p.run(`(() => { const d = quantelish.doc, g = d.bctx; d.useGpu = ${gpu}; g.clearRect(0, 0, d.w, d.h); g.fillStyle = '#000'; for (const x of [600, 605]) g.fillRect(x, 400, 2, 800); })()`);
      await stroke(p, 'smudge', BLUE, [[580, 800], [1300, 800]], { size, softness: 0.25 });
      const ripple = await p.run(`(() => { const a = quantelish.doc.bctx.getImageData(640, 800, 300, 1).data, v = Array.from({ length: 300 }, (_, i) => a[i * 4 + 3]); let most = 0; for (let i = 14; i < 286; i++) { let m = 0; for (let k = -12; k <= 12; k++) m += v[i + k] / 25; most = Math.max(most, Math.abs(v[i] - m)); } return most; })()`);
      assert.ok(ripple < most, `${size} px ${gpu ? 'with' : 'without'} the chip: ripple of ${ripple.toFixed(1)} levels`);
    }
    await scene(true, false);
    const i = await remember(p);
    await p.run(`(async () => { const { gpu } = await import('/js/gpu.js'), d = quantelish.doc, b = { tool: 'smudge', size: 100, softness: 0.5, opacity: 1, colour: ${JSON.stringify(BLUE)} };
      d.beginStroke(b, { x: 600, y: 900, pressure: 1 }); d.strokeTo({ x: 700, y: 900, pressure: 1 }); d.flush(); gpu().gl.getExtension('WEBGL_lose_context').loseContext(); d.strokeTo({ x: 800, y: 900, pressure: 1 }); d.endStroke(); })()`);
    await same(p, i, 'a stroke cut short leaves the picture as it was');
    await stroke(p, 'smudge', BLUE, [[600, 900], [900, 900]], { size: 100 }); assert.ok((await differs(p, i)).count > 100, 'and smudging still works');
  },

  async 'painting with a pointer, and shapes'(p) {
    await p.drag([300, 400], [500, 420], [700, 400]);
    assert.equal(await p.run('quantelish.doc.undoStack.length'), 1);
    await tab(p, 'shapes'); await p.click('[data-shape="rect"]'); await p.click('[data-fill="1"]');
    await p.drag([800, 500], [900, 600], [1000, 700]);
    const v = await p.run(`(() => { const r = document.querySelector('#viewport').getBoundingClientRect(), v = quantelish.view; return [(900 - r.left - v.tx) / v.s, (600 - r.top - v.ty) / v.s]; })()`);
    assert.equal((await pixel(p, ...v.map(Math.round)))[3], 255, 'the rectangle is filled');
    await p.click('#undo'); await p.click('#undo');
    assert.equal(await p.run('quantelish.doc.undoStack.length'), 0);
  },

  async 'revisions: scrub, append, set aside, reload'(p) {
    await tab(p, 'picture');
    for (let i = 0; i < 3; i++) { await stroke(p, 'paint', BLUE, [[200, 300 + i * 200], [1500, 300 + i * 200]]); await save(p); await remember(p); }
    assert.equal(await value(p, 'revision'), '3 of 3');
    const back = async (n) => { await p.click('[data-val="revision"]', 0.06); await p.until(`quantelish.doc.meta.rev === ${n} && !quantelish.doc.meta.dirty`, `revision ${n}`); };
    await back(2); await back(1);
    await same(p, 0, 'revision 1 is just as it was saved');
    await stroke(p, 'paint', YELLOW, [[200, 1200], [1500, 1200]]); await save(p);
    assert.equal(await value(p, 'revision'), '4 of 4', 'saving an old revision appends');
    await stroke(p, 'paint', YELLOW, [[200, 1400], [1500, 1400]]);
    await remember(p);
    await back(3);
    await same(p, 2, 'revision 3');
    await p.click('#undo');
    await same(p, 3, 'undo brings back unsaved changes');
    const here = `(() => { const d = quantelish.doc; return [300, 700, 1100, 1200, 1400].map((y) => d.pick(800, y).b).join(); })()`;
    await p.click('#undo'); const last = await p.run(here);
    await p.open(); await p.until(`quantelish.file?.count === 4 && quantelish.doc.meta.rev === 4`, 'the last file to reopen');
    assert.equal(await p.run(here), last, 'the same after a reload');
  },

  async 'autosave: unsaved work comes back, and only unsaved work'(p) {
    const drafts = () => p.run(`new Promise((r) => { indexedDB.open('quantelish').onsuccess = (e) => { e.target.result.transaction('revs').objectStore('revs').getAllKeys().onsuccess = (g) => r(g.target.result.filter((k) => k[0] === 'draft').length); }; })`);
    const drafted = async (n) => { for (const end = Date.now() + 8000; Date.now() < end; await sleep(50)) if (await drafts() === n) return; throw new Error(`never had ${n} drafts`); };
    const blue = (y) => pixel(p, 800, y).then(([r, g, b, a]) => a === 255 && b === 200), meta = () => p.run('({ ...quantelish.doc.meta })');
    const reload = async (dirty) => { await p.open(); await p.until(`quantelish.doc.meta.dirty === ${dirty} && (${dirty} || quantelish.doc.meta.rev > 0)`, dirty ? 'the draft to come back' : 'the saved picture'); };
    // a picture that was never saved, with a name
    await tab(p, 'picture'); await p.click('.fname'); await p.type('Boats', 'Enter');
    await stroke(p, 'paint', BLUE, [[200, 300], [1500, 300]]); await drafted(1);
    await reload(true); assert.ok(await blue(300), 'the painting came back');
    assert.equal(await p.run(`document.querySelector('#docname').textContent`), 'Boats');
    await p.click('#undo'); assert.ok(!(await blue(300)), 'undo takes it away'); await p.click('#redo');
    await act(p, 'save'); await p.until('quantelish.file?.count === 1'); assert.equal(await drafts(), 0, 'saving uses up the draft');
    // changes to a saved file, made to an older revision
    await stroke(p, 'paint', BLUE, [[200, 500], [1500, 500]]); await save(p);
    await p.click('[data-val="revision"]', 0.06); await p.until('quantelish.doc.meta.rev === 1 && !quantelish.doc.meta.dirty');
    await stroke(p, 'paint', BLUE, [[200, 700], [1500, 700]]); await drafted(1);
    await reload(true); assert.deepEqual([await blue(300), await blue(500), await blue(700)], [true, false, true]);
    await p.click('#undo'); assert.deepEqual(await meta(), { rev: 1, dirty: false }); assert.ok(!(await blue(700)));
    await drafted(0); await p.click('#redo'); await drafted(1);
    // saved, there's nothing to bring back; told not to save, it stays gone
    await save(p); await reload(false); assert.equal((await meta()).rev, 3);
    await stroke(p, 'paint', BLUE, [[200, 900], [1500, 900]]); await drafted(1);
    await act(p, 'new'); await answer(p, 'alt'); await p.until('!quantelish.file'); await drafted(0);
    await p.open(); await sleep(400); assert.deepEqual(await meta(), { rev: 0, dirty: false });
  },

  async 'undo, redo and the colour stack are still there after reopening'(p) {
    const lens = () => p.run('[quantelish.doc.undoStack.length, quantelish.doc.redoStack.length]'), meta = () => p.run('({ ...quantelish.doc.meta })');
    const kept = () => p.run(`new Promise((r) => { indexedDB.open('quantelish').onsuccess = (e) => { const s = e.target.result.transaction('revs').objectStore('revs'); s.get(['undo', 'list']).onsuccess = (l) => { s.getAllKeys().onsuccess = (g) => r({ list: l.target.result && [l.target.result.undo.length, l.target.result.redo.length, l.target.result.dirty, l.target.result.rev], steps: g.target.result.filter((k) => k[0] === 'undo' && k[1] !== 'list').length }); }; }; })`);
    const settled = async () => { const [u, r] = await lens(), m = await meta(), want = JSON.stringify({ list: [u, r, m.dirty, m.rev], steps: u + r }); let k; for (const end = Date.now() + 8000; Date.now() < end; await sleep(60)) if ((k = JSON.stringify(await kept())) === want) return; throw Error(`kept ${k}, expected ${want}`); };
    // pictures are told apart by their exact pixels: these outlast a reload, as `seen` doesn't
    const look = () => p.run(`(async () => [...new Uint8Array(await crypto.subtle.digest('SHA-1', ${SEEN}))].join())()`), step = (w) => p.run(`quantelish.doc.${w}()`);
    const reopen = async () => { await settled(); const was = [await look(), await lens(), await meta()]; await p.open(); await p.until(`!quantelish.busy && quantelish.doc.undoStack.length + quantelish.doc.redoStack.length === ${was[1][0] + was[1][1]}`, 'the history to come back'); assert.deepEqual([await look(), await lens(), await meta()], was, 'just as it was left'); };
    // a picture never saved, with every kind of stroke, left in the middle of its history
    const looks = [await look()];
    for (const [i, tool] of ['paint', 'airbrush', 'chalk', 'smudge', 'tint', 'eraser', 'pencil'].entries()) { await stroke(p, tool, i % 2 ? BLUE : YELLOW, [[200, 200 + i * 60], [1500, 700 - i * 40]], { pigment: i % 3 === 0, opacity: 0.8 }); looks.push(await look()); }
    await step('undo'); await step('undo'); await p.run(`for (const r of [10, 120, 240]) quantelish.setColour({ r, g: 20, b: 30 }, true)`); await p.run('quantelish.state.si = 1; quantelish.setColour(quantelish.state.stack[1])');
    const stack = await p.run('JSON.stringify([quantelish.state.stack, quantelish.state.si])'); await sleep(500);
    await reopen(); assert.equal(await p.run('JSON.stringify([quantelish.state.stack, quantelish.state.si])'), stack, 'the colour stack');
    for (let i = 4; i >= 0; i--) { await step('undo'); assert.equal(await look(), looks[i], `undo to ${i}`); }
    assert.deepEqual(await meta(), { rev: 0, dirty: false }); await reopen(); // all undone: a blank picture that can still be redone
    for (let i = 1; i <= 7; i++) { await step('redo'); assert.equal(await look(), looks[i], `redo to ${i}`); }
    // saved, the history goes with the file, across the save
    await tab(p, 'picture'); await save(p); await reopen(); assert.deepEqual(await meta(), { rev: 1, dirty: false }); await step('undo'); assert.equal(await look(), looks[6]); await reopen(); await step('redo'); assert.deepEqual(await meta(), { rev: 1, dirty: false });
    // a trip back to an older revision is a step too, and reopening stays there
    await stroke(p, 'paint', BLUE, [[200, 1200], [1500, 1200]]); await save(p); const two = await look(); await tab(p, 'picture');
    await p.click('[data-val="revision"]', 0.06); await p.until('quantelish.doc.meta.rev === 1 && !quantelish.busy'); await reopen(); assert.equal((await meta()).rev, 1); await step('undo'); assert.equal(await look(), two); assert.equal((await meta()).rev, 2);
    // a history that doesn't belong to the draft isn't used; the picture still comes back
    await stroke(p, 'paint', YELLOW, [[200, 1400], [1500, 1400]]); await settled(); const mine = await look();
    await p.run(`new Promise((r) => { indexedDB.open('quantelish').onsuccess = (e) => { const t = e.target.result.transaction('revs', 'readwrite'), s = t.objectStore('revs'); s.get(['undo', 'list']).onsuccess = (l) => s.put({ ...l.target.result, stamp: 1 }, ['undo', 'list']); t.oncomplete = r; }; })`);
    await p.open(); await p.until('!quantelish.busy && quantelish.doc.meta.dirty'); assert.equal(await look(), mine); assert.deepEqual(await lens(), [1, 0]);
    // and if a step has gone missing, the newer ones still work
    for (let i = 0; i < 3; i++) await stroke(p, 'paint', BLUE, [[200, 300 + i * 99], [900, 300]]); await settled();
    await p.run(`new Promise((r) => { indexedDB.open('quantelish').onsuccess = (e) => { const t = e.target.result.transaction('revs', 'readwrite'), s = t.objectStore('revs'); s.get(['undo', 'list']).onsuccess = (l) => s.delete(['undo', l.target.result.undo.at(-3)]); t.oncomplete = r; }; })`);
    await p.open(); await p.until('!quantelish.busy && quantelish.doc.undoStack.length === 2');
    // told not to keep the changes, nothing is left behind
    await tab(p, 'picture'); await act(p, 'new'); await answer(p, 'alt'); await p.until('!quantelish.file'); await sleep(300); assert.deepEqual(await kept(), { steps: 0 });
  },

  async 'layers: every change undoes, and lasts through saving and reopening'(p) {
    await p.run('quantelish.doc.reset(800, 500)'); // small, so every layer can be kept at every step to compare
    // the layers, and each one's pixels: canvases may round see-through pixels a level differently from one read to the next
    const snap = () => p.run(`(() => { const d = quantelish.doc; (window.ls ??= []).push({ desc: JSON.stringify(d.describe()), px: d.layers.map((l) => l.ctx.getImageData(0, 0, d.w, d.h).data) }); return ls.length - 1; })()`);
    const differ = (i) => p.run(`(() => { const d = quantelish.doc, s = ls[${i}], now = JSON.stringify(d.describe()); if (now !== s.desc) return now + ' instead of ' + s.desc;
      for (let k = 0; k < d.layers.length; k++) { const a = d.layers[k].ctx.getImageData(0, 0, d.w, d.h).data, b = s.px[k]; let n = 0; for (let j = 0; j < a.length; j++) if (Math.abs(a[j] - b[j]) > 2) n++; if (n) return 'layer ' + k + ': ' + n + ' values differ'; } return ''; })()`);
    const same = async (i, what) => assert.equal(await differ(i), '', what);
    // the few compared after a reload go out of the page and back
    const carried = new Map(), carry = async (...is) => { for (const i of is) carried.set(i, await p.run(`(() => { const s = ls[${i}], b64 = (a) => { let t = ''; for (let k = 0; k < a.length; k += 32768) t += String.fromCharCode(...a.subarray(k, k + 32768)); return btoa(t); }; return { desc: s.desc, px: s.px.map(b64) }; })()`)); };
    const bring = async () => { for (const [i, s] of carried) await p.run(`((i, s) => { (window.ls ??= [])[i] = { desc: s.desc, px: s.px.map((t) => Uint8ClampedArray.from(atob(t), (c) => c.charCodeAt(0))) }; })(${i}, ${JSON.stringify(s)})`); };
    const L = (a) => p.click(`[data-layers="${a}"]`), step = (w) => p.run(`quantelish.doc.${w}()`), count = () => p.run('quantelish.doc.layers.length');
    const flat = () => p.run(`[...quantelish.doc.flatten().getContext('2d').getImageData(400, 150, 1, 1).data].join()`);
    await tab(p, 'picture'); await act(p, 'layers');
    assert.ok(await p.run(`!document.querySelector('.thumb') && !!document.querySelector('.lyr-list')`), 'the layers take the place of the details');
    assert.deepEqual(await p.run(`[...document.querySelectorAll('[data-val="revision"] .lab, [data-val="revision"] .num')].map((e) => e.textContent)`), ['Rev', 'none']);
    const seen = [await snap()], did = async (what) => { assert.notEqual(await differ(seen.at(-1)), '', what + ' changed something'); seen.push(await snap()); };
    await stroke(p, 'paint', BLUE, [[100, 150], [700, 150]]); await did('a stroke');
    await L('add'); await did('new'); await stroke(p, 'paint', YELLOW, [[100, 120], [700, 260]], { pigment: true }); await did('a stroke on it');
    assert.deepEqual(await p.run('[...quantelish.doc.layers[0].ctx.getImageData(400, 150, 1, 1).data]'), [40, 72, 200, 255], 'the first layer is untouched underneath');
    await L('copy'); await did('copy');
    await stroke(p, 'smudge', YELLOW, [[200, 150], [450, 300]], { size: 90 }); await did('smudge on the copy');
    await L('down'); await did('down'); await L('up'); await did('up');
    await p.click('.lname'); await p.type('Sun', 'Enter'); await did('rename');
    await p.click('[data-eye="0"]'); await did('hide');
    await p.drag(...await p.run(`(() => { const b = document.querySelector('[data-val="layeropacity"]').getBoundingClientRect(); return [[b.left + b.width * 0.8, b.top + 15], [b.left + b.width * 0.75, b.top + 15], [b.left + b.width * 0.3, b.top + 15]]; })()`)); await did('opacity');
    assert.equal(await p.run('quantelish.doc.undoStack.length'), seen.length - 1, 'an opacity drag is one step');
    await L('merge'); await did('merge'); await L('drop'); await did('delete');
    for (let i = seen.length - 2; i >= 0; i--) { await step('undo'); await same(seen[i], `undo to ${i}`); }
    for (let i = 1; i < seen.length; i++) { await step('redo'); await same(seen[i], `redo to ${i}`); }
    // back to three layers, one hidden and one faint, and saved
    for (let i = 0; i < 2; i++) await step('undo');
    const three = seen.at(-3), looks = await flat();
    await save(p); assert.equal(await p.run(`new Promise((r) => { indexedDB.open('quantelish').onsuccess = (e) => { e.target.result.transaction('revs').objectStore('revs').get([quantelish.file.id, 1]).onsuccess = (g) => r(g.target.result.layers?.length); }; })`), 3, 'kept as layers');
    assert.equal(await p.run(`document.querySelector('[data-val="revision"] .num').textContent`), '1 of 1');
    const back = async () => { await carry(three, seen.at(-4), ...(drafted === undefined ? [] : [drafted])); await p.open(); await p.until('!quantelish.busy && quantelish.file'); await bring(); };
    let drafted;
    await back(); await same(three, 'reopened, just the same'); assert.equal(await flat(), looks, 'and looks the same');
    await step('undo'); await same(seen.at(-4), 'and its history too');
    // unsaved layer changes come back as a draft, history and all
    await step('redo'); await tab(p, 'picture'); await L('add'); await stroke(p, 'paint', BLUE, [[100, 400], [700, 400]]); drafted = await snap();
    await sleep(1600); await back(); await same(drafted, 'the draft'); await step('undo'); await step('undo'); await same(three, 'undone');
    // a trip through the revisions puts all the layers back
    await step('redo'); await step('redo'); await save(p); await tab(p, 'picture');
    await p.click('[data-val="revision"]', 0.06); await p.until('quantelish.doc.meta.rev === 1 && !quantelish.busy'); await same(three, 'revision 1');
    await step('undo'); await same(drafted, 'undo the trip');
    // the restore brush works layer by layer, from the same layer in the revision
    await p.run('quantelish.doc.choose(0)'); await p.run('quantelish.doc.show(0, true)');
    await stroke(p, 'eraser', BLUE, [[100, 150], [700, 150]], { size: 90 }); assert.equal((await pixel(p, 400, 150))[3], 0);
    await stroke(p, 'restore', BLUE, [[100, 150], [700, 150]], { size: 90 }); assert.deepEqual(await pixel(p, 400, 150), [40, 72, 200, 255], 'restored');
    // an eraser on an upper layer shows, as it goes, what it will leave
    await p.run('quantelish.doc.choose(1)'); await p.run(`(() => { const d = quantelish.doc; d.beginStroke({ tool: 'eraser', size: 80, softness: 0.3, opacity: 0.7, colour: { r: 0, g: 0, b: 0 } }, { x: 300, y: 100, pressure: 1 }); d.strokeTo({ x: 330, y: 300, pressure: 1 }); d.flush(); })()`);
    const shown = await p.run(`[...document.querySelector('#stage .s-view').getContext('2d').getImageData(312, 190, 1, 1).data]`);
    await p.run('quantelish.doc.endStroke()'); (await p.run(`[...quantelish.doc.bctx.getImageData(312, 190, 1, 1).data]`)).forEach((v, k) => near(v, shown[k], 2, 'as shown'));
    // an image as a layer: above the chosen one, scaled to fit, in the middle, and undone in one step
    const layers = await count(), steps = await p.run('quantelish.doc.undoStack.length');
    await p.run(`(async () => { const c = document.createElement('canvas'); c.width = 1600; c.height = 500; const g = c.getContext('2d'); g.fillStyle = '#2048c8'; g.fillRect(0, 0, 1600, 500);
      const t = new DataTransfer(); t.items.add(new File([await new Promise((r) => c.toBlob(r))], 'Sea.png', { type: 'image/png' })); const f = document.querySelector('#layerfile'); f.files = t.files; f.dispatchEvent(new Event('change')); })()`);
    await p.until(`quantelish.doc.layers.length === ${layers + 1}`, 'the new layer');
    assert.deepEqual(await p.run('[quantelish.doc.active, quantelish.doc.layer.name, quantelish.doc.undoStack.length]'), [2, 'Sea', steps + 1]);
    const at = (x, y) => p.run(`[...quantelish.doc.copyOf(quantelish.doc.layer).getContext('2d').getImageData(${x}, ${y}, 1, 1).data].join()`); // as it's placed on the picture
    assert.deepEqual([await at(400, 250), await at(400, 130), await at(400, 115)], ['32,72,200,255', '32,72,200,255', '0,0,0,0'], 'as wide as the picture, in the middle');
    assert.deepEqual(await p.run('[quantelish.doc.layer.canvas.width, quantelish.doc.layer.canvas.height, JSON.stringify(quantelish.doc.layer.rect)]'), [1600, 500, JSON.stringify({ x: 0, y: 125, w: 800, h: 250 })], 'kept at its own size');
    await stroke(p, 'eraser', BLUE, [[300, 250], [500, 250]], { size: 60 }); await stroke(p, 'restore', BLUE, [[300, 250], [500, 250]], { size: 80 }); assert.equal(await at(400, 250), '32,72,200,255', 'restore brings the image back');
    for (let i = 0; i < 3; i++) await step('undo'); assert.equal(await count(), layers, 'undone');
    // a hidden layer can't be painted on; and there's a most layers there can be
    await p.run('quantelish.doc.show(1, false)'); const before = await snap(); await p.drag([500, 400], [700, 500]); await same(before, 'nothing painted on the hidden layer');
    const most = await p.run('quantelish.doc.mostLayers'); for (let i = await count(); i < most + 1; i++) await L('add'); assert.equal(await count(), most);
  },

  async 'layers: blend modes, and resizing that loses nothing'(p) {
    await p.run('quantelish.doc.reset(800, 500)');
    await stroke(p, 'paint', BLUE, [[0, 150], [800, 150]], { size: 100 });
    await tab(p, 'picture'); await act(p, 'layers');
    // stripes a pixel wide, at twice the picture's size
    await p.run(`(async () => { const c = document.createElement('canvas'); c.width = 1600; c.height = 1000; const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, 1600, 1000); g.fillStyle = '#000'; for (let x = 0; x < 1600; x += 2) g.fillRect(x, 0, 1, 1000);
      const t = new DataTransfer(); t.items.add(new File([await new Promise((r) => c.toBlob(r))], 'Stripes.png', { type: 'image/png' })); const f = document.querySelector('#layerfile'); f.files = t.files; f.dispatchEvent(new Event('change')); })()`);
    await p.until('quantelish.doc.layers.length === 2', 'the image layer');
    const rect = () => p.run('JSON.stringify(quantelish.doc.rectOf(quantelish.doc.layer))'), R = (x, y, w, h) => JSON.stringify({ x, y, w, h });
    assert.equal(await rect(), R(0, 0, 800, 500), 'fitted'); assert.equal(await p.run('quantelish.doc.layer.canvas.width'), 1600, 'at its own size');
    const seen = (x, y) => p.run(`[...quantelish.doc.flatten().getContext('2d').getImageData(${x}, ${y}, 1, 1).data.slice(0, 3)].join()`);
    const type = async (k, v) => { await p.run(`(() => { const f = document.querySelector('[data-rect="${k}"]'); f.value = '${v}'; f.dispatchEvent(new Event('change', { bubbles: true })); })()`); };
    await p.click('[data-layers="resize"]'); assert.ok(await p.run(`!!document.querySelector('.lyr-rect') && !document.querySelector('#handles').hidden`), 'handles and numbers');
    assert.equal(await p.run(`document.querySelector('[data-rect="w"]').value`), '800');
    // typed in: full size, one to one
    const steps = await p.run('quantelish.doc.undoStack.length');
    for (const [k, v] of [['w', 1600], ['h', 1000], ['x', -401], ['y', -250]]) await type(k, v);
    assert.equal(await rect(), R(-401, -250, 1600, 1000)); assert.equal(await p.run('quantelish.doc.undoStack.length'), steps + 4, 'a step each');
    const sharp = async (what) => { for (let x = 300; x < 306; x++) assert.equal(await seen(x, 300), (x + 401) % 2 ? '255,255,255' : '0,0,0', `${what}: pixel ${x}`); };
    await sharp('one to one');
    // made tiny and big again, it's just as sharp: nothing was lost
    await type('w', 7); await type('h', 5); await type('w', 1600); await type('h', 1000); await sharp('after shrinking');
    for (let i = 0; i < 8; i++) await p.run('quantelish.doc.undo()'); assert.equal(await rect(), R(0, 0, 800, 500), 'undone');
    // sums, as in Affinity: worked out, rounded to whole pixels; anything else changes nothing
    for (const [k, typed, want] of [['w', '800/2', R(0, 0, 400, 500)], ['h', '*2', R(0, 0, 400, 1000)], ['x', '(120 + 40) * 1.5', R(240, 0, 400, 1000)], ['x', '300px − 12', R(288, 0, 400, 1000)], ['y', '-25.4', R(288, -25, 400, 1000)], ['w', '+ 10px', R(288, -25, 410, 1000)], ['w', '2 × 3 ÷ 4', R(288, -25, 2, 1000)]]) {
      await type(k, typed); assert.equal(await rect(), want, typed);
    }
    for (const bad of ['alert(1)', '2+', '(3', '1/0', 'w*2', '0']) { await type('w', bad); assert.equal(await rect(), R(288, -25, 2, 1000), bad); assert.equal(await p.run(`document.querySelector('[data-rect="w"]').value`), '2', 'shown as it is'); }
    for (let i = 0; i < 7; i++) await p.run('quantelish.doc.undo()'); assert.equal(await rect(), R(0, 0, 800, 500), 'a step each');
    // handles: a corner keeps the shape, a side stretches, inside moves; one step each
    await p.run('quantelish.doc.move(1, { x: 300, y: 200, w: 200, h: 125 }, quantelish.doc.describe())');
    const handle = (h) => p.run(`(() => { const b = document.querySelector('#handles [data-h="${h}"]').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`), s = await p.run('quantelish.view.s');
    let [hx, hy] = await handle('se'); await p.drag([hx, hy], [hx + 30, hy + 5], [hx + 100 * s, hy + 20 * s]); assert.equal(await rect(), R(300, 200, 300, 188), 'the corner keeps its shape');
    [hx, hy] = await handle('w'); await p.drag([hx, hy], [hx - 10, hy], [hx - 50 * s, hy]); assert.equal(await rect(), R(250, 200, 350, 188), 'a side stretches');
    const mid = await p.run(`(() => { const b = document.querySelector('#handles .hbox').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
    await p.drag(mid, [mid[0] + 10, mid[1]], [mid[0] - 40 * s, mid[1] + 30 * s]); assert.equal(await rect(), R(210, 230, 350, 188), 'moved');
    await p.run('quantelish.doc.undo()'); assert.equal(await rect(), R(250, 200, 350, 188), 'one step');
    // the numbers say where it is, and keep out of its way
    const boxes = () => p.run(`['.hbox', '.htip'].map((s) => { const b = document.querySelector('#handles ' + s).getBoundingClientRect(); return [b.left, b.top, b.right, b.bottom]; })`);
    const apart = ([a, b]) => a[2] <= b[0] || b[2] <= a[0] || a[3] <= b[1] || b[3] <= a[1];
    assert.equal(await p.run(`document.querySelector('#handles .htip').textContent`), 'x 250  y 200  w 350  h 188');
    for (const r of [[250, 200, 350, 188], [0, 0, 800, 420], [0, 80, 800, 420], [-20, -20, 840, 540]]) { await p.run(`quantelish.doc.move(1, ${R(...r)})`); assert.ok(apart(await boxes()) || r[2] > 800, `clear of ${r}`); }
    // blend: the right of the button goes on, the left back
    await p.click('[data-layers="blend"]', 0.9); assert.equal(await p.run('quantelish.doc.layer.blend'), 'multiply');
    assert.equal(await p.run(`getComputedStyle(quantelish.doc.layer.canvas).mixBlendMode`), 'multiply');
    await p.run('quantelish.doc.move(1, { x: 0, y: 0, w: 800, h: 500 })');
    const top = await p.run('[...quantelish.doc.copyOf(quantelish.doc.layer).getContext(\'2d\').getImageData(300, 150, 1, 1).data]'), got = (await seen(300, 150)).split(',').map(Number);
    [40, 72, 200].forEach((b, k) => near(got[k], (top[k] * b) / 255, 2, 'multiplied'));
    await p.click('[data-layers="blend"]', 0.1); assert.equal(await p.run('quantelish.doc.layer.blend'), 'normal');
    // painting fixes it at its size, and one undo puts it back as it was
    await p.click('[data-layers="resize"]'); await p.run(`quantelish.doc.move(1, ${R(100, 50, 400, 250)}, quantelish.doc.describe())`);
    await stroke(p, 'paint', YELLOW, [[150, 100], [300, 100]]); assert.deepEqual(await p.run('[quantelish.doc.layer.rect, quantelish.doc.layer.canvas.width]'), [null, 800]);
    await p.run('quantelish.doc.undo()'); assert.deepEqual(await p.run('[JSON.stringify(quantelish.doc.layer.rect), quantelish.doc.layer.canvas.width]'), [R(100, 50, 400, 250), 1600]);
    // and all of it lasts through saving and reopening
    await p.click('[data-layers="blend"]', 0.9); await save(p); await p.open(); await p.until('!quantelish.busy && quantelish.file');
    assert.deepEqual(await p.run('[JSON.stringify(quantelish.doc.layers[1].rect), quantelish.doc.layers[1].blend, quantelish.doc.layers[1].canvas.width]'), [R(100, 50, 400, 250), 'multiply', 1600]);
  },

  async 'files: name, rename, duplicate, delete'(p) {
    await tab(p, 'picture');
    await p.click('.fname'); await p.type('Boats', 'Enter');
    for (let i = 0; i < 2; i++) { await stroke(p, 'paint', BLUE, [[200, 300 + i * 200], [900, 300]]); const n = i + 1; await act(p, 'save'); await p.until(`quantelish.file?.count === ${n}`, 'a save that needs no name'); }
    await act(p, 'pictures'); await p.until(`document.querySelector('[data-act="duplicate"]') && document.querySelectorAll('.files button').length === 1`);
    await act(p, 'duplicate'); await p.until(`document.querySelectorAll('.files button').length === 2`);
    assert.deepEqual(await files(p), ['Boats copy', 'Boats']);
    await p.click('.fname'); await p.type('Harbour', 'Enter'); await p.until(`document.querySelector('.files button span').textContent === 'Harbour'`, 'the rename');
    await act(p, 'delete'); await answer(p, 'cancel'); assert.equal((await files(p)).length, 2, 'cancel deletes nothing');
    await act(p, 'delete'); await answer(p, 'ok'); await p.until(`document.querySelectorAll('.files button').length === 1`);
    assert.deepEqual(await files(p), ['Boats']);
    assert.equal(await p.run('quantelish.file.name'), 'Boats', 'the open picture was left alone');
    const left = await p.run(`new Promise((r) => { indexedDB.open('quantelish').onsuccess = (e) => { e.target.result.transaction('revs').objectStore('revs').getAllKeys().onsuccess = (g) => r(g.target.result.filter((k) => k[0] !== 'undo').length); }; })`);
    assert.equal(left, 2, 'deleting a file deletes its revisions');
  },

  async 'the mixing area survives resizing and reloading'(p) {
    const paint = `(() => { const m = quantelish.palette.mix; if (!m) return 0; return m.bctx.getImageData(0, 0, m.w, m.h).data.filter((v, i) => i % 4 === 3 && v > 127).length; })()`;
    const show = async () => { await p.click('#persist [data-act="palette"]'); await sleep(350); };
    await show(); await set(p, { tool: 'tint', size: 40 }); // a tool that can't work there must still paint
    const b = await p.run(`(() => { const r = document.querySelector('.pal-mix').getBoundingClientRect(); return [r.left, r.right]; })()`);
    await p.drag([b[0] + 30, 250], [(b[0] + b[1]) / 2, 250], [b[1] - 30, 250]);
    const before = await p.run(paint); assert.ok(before > 5000, 'paint went down');
    await p.size(744); assert.equal(await p.run(paint), before, 'shrinking the window loses nothing');
    await sleep(1000); await p.open(); await show(); await p.until(`${paint} > 0`, 'the mix to come back');
    assert.equal(await p.run(paint), before, 'the same after a reload at a smaller size');
    await p.click('.pal-clean'); await answer(p, 'cancel'); assert.equal(await p.run(paint), before);
    await p.click('.pal-clean'); await answer(p, 'ok'); await p.until(`${paint} === 0`, 'the mix to be cleaned');
  },

  async 'the menu fits or pans at every width'(p) {
    for (const w of [600, 744, 834, 934, 1024, 1112, 1194, 1366]) {
      await p.size(w);
      for (const t of ['paint', 'shapes', 'colour', 'picture']) {
        await p.run(`document.querySelector('#cats [data-cat="${t}"]').click()`); await sleep(40);
        const bad = await p.run(`(() => { const o = [], m = document.querySelector('#mid'), R = (e) => e.getBoundingClientRect(), last = R(document.querySelector('#persist'));
          if (last.right > innerWidth + 1) o.push('last column off screen'); if (R(m).right > last.left + 1) o.push('menu runs under the last column');
          for (const e of m.querySelectorAll('.cell, .hexv, .pos, dd')) if (e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).display !== 'inline' || R(e).height > 44) o.push('clipped or wrapped: ' + e.textContent.trim());
          m.scrollLeft = 1e6; if (R(m.lastElementChild.lastElementChild).right > R(m).right + 1) o.push('the end is out of reach'); m.scrollLeft = 0; return o; })()`);
        assert.deepEqual(bad, [], `${t} at ${w}`);
        if (w >= 1194) assert.ok(await p.run(hidden) <= 1, `${t} fits at ${w}`);
      }
    }
  },

  async 'two fingers pan the menu, one never does'(p) {
    await p.size(744); await tab(p, 'colour');
    await p.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const swipe = async (starts, dx) => {
      const touch = (type, pts) => p.cdp('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
      for (let k = 1; k <= starts.length; k++) await touch('touchStart', starts.slice(0, k));
      for (let i = 1; i <= 8; i++) { await touch('touchMove', starts.map(([x, y]) => [x + (dx * i) / 8, y])); await sleep(10); }
      await sleep(120); await touch('touchEnd', []); await sleep(60);
      return p.run(`document.querySelector('#mid').scrollLeft`);
    };
    const colour = () => p.run('JSON.stringify(quantelish.state.colour)'), c = await colour();
    const r = await p.run(`(() => { const b = document.querySelector('[data-val="hue"]').getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })()`);
    near(await swipe([r, [r[0] + 60, r[1] + 40]], -120), 120, 12, 'panned with the fingers');
    assert.equal(await colour(), c, 'the slider under the fingers was put back');
    await p.run(`document.querySelector('#mid').scrollLeft = 0`);
    assert.equal(await swipe([[200, 120]], -60), 0);
    assert.equal(await swipe([r], 40), 0);
    assert.notEqual(await colour(), c, 'one finger moves the slider');
  },

  async 'everything stays clear of the iPad status bar'(p) {
    const tops = () => p.run(`['.badge', '#persist .cell', '#viewport'].map((s) => Math.round(document.querySelector(s).getBoundingClientRect().top))`);
    const flip = () => act(p, 'flip').then(() => sleep(80));
    assert.deepEqual(await tops(), [0, 5, 155], 'no bar, no strip');
    // an iPad that says how tall the bar is
    await p.cdp('Emulation.setSafeAreaInsetsOverride', { insets: { top: 24 } }); await sleep(80);
    assert.deepEqual(await tops(), [24, 29, 179]);
    await flip(); assert.equal((await tops())[2], 24, 'the picture clears it when the menu is at the bottom'); await flip();
    await p.cdp('Emulation.setSafeAreaInsetsOverride', { insets: {} });
    // one that doesn't: opened from the Home Screen, covering the whole screen, portrait then landscape
    await p.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `Object.defineProperty(navigator, 'standalone', { get: () => true }); for (const [k, v] of [['width', 834], ['height', 1194]]) Object.defineProperty(screen, k, { get: () => v });` });
    for (const [w, h, want] of [[834, 1194, 32], [1194, 834, 32], [1194, 802, 0]]) {
      await p.size(w, h); await p.open();
      assert.equal((await tops())[0], want, `${w} x ${h}`);
      assert.equal(await p.run(`document.querySelector('#viewport').getBoundingClientRect().bottom`), h, 'and nothing is pushed off the bottom');
      assert.equal(await value(p, 'zoom'), '100%', 'a new picture still fits exactly');
    }
  },

  async 'on the picture, two fingers drag or pinch, not both by accident'(p) {
    await p.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 });
    const view = () => p.run(`({ z: Math.round(quantelish.view.s * 200), x: quantelish.view.tx, y: quantelish.view.ty })`);
    const move = async (steps, at) => { // at(0 … 1) gives both fingers
      const touch = (type, f) => p.cdp('Input.dispatchTouchEvent', { type, touchPoints: f.map(([x, y], id) => ({ x, y, id })) });
      await touch('touchStart', at(0).slice(0, 1)); await touch('touchStart', at(0));
      for (let i = 1; i <= steps; i++) { await touch('touchMove', at(i / steps)); await sleep(16); }
      await touch('touchEnd', []); await sleep(40); return view();
    };
    // a long sloppy drag, with the fingers drifting 45 px apart on the way
    let v = await move(25, (t) => [[500 + 300 * t, 400 + 120 * t], [620 + 345 * t, 430 + 120 * t]]);
    assert.equal(v.z, 100, 'dragging left the zoom alone'); near(v.x, 322, 12, 'and followed the fingers across'); near(v.y, 120, 8, 'and down');
    v = await move(4, (t) => [[700 - 250 * t, 500], [800 - 250 * t, 560]]); assert.equal(v.z, 100, 'a quick flick too');
    // once it's a drag it stays one: stopping, turning back and spreading the fingers 130 px
    v = await move(40, (t) => [[500 + 200 * Math.min(1, t * 3) - 150 * Math.max(0, t - 0.5), 500], [620 + 200 * Math.min(1, t * 3) + 110 * Math.max(0, t - 0.4), 520]]); assert.equal(v.z, 100, 'a drag whose fingers spread at the end');
    v = await move(30, (t) => [[500 + 6 * Math.sin(t * 40), 400 + 160 * t], [600 - 8 * Math.sin(t * 33), 400 + 130 * t]]); assert.equal(v.z, 100, 'an unsteady one');
    v = await move(15, (t) => [[600 - 100 * t, 500], [700 + 100 * t, 500]]); near(v.z, 235, 30, 'a pinch zooms, less the little it takes to tell it from a drag');
    v = await move(60, (t) => [[550 + 60 * t, 500], [750 - 60 * t, 500]]); assert.ok(v.z < 200, 'so does a slow one');
    const z = v.z; v = await move(15, (t) => [[600, 500], [700 + 150 * t, 500]]); assert.ok(v.z > z * 1.5, 'and one with the thumb held still');
    assert.equal(await p.run('quantelish.doc.undoStack.length'), 0, 'none of it painted');
  },

  async 'a resting hand neither paints nor moves the picture'(p) {
    // fingers are made by hand here: Chrome's own can't be cancelled one at a time
    await p.run(`(() => { const v = document.querySelector('#viewport'); v.setPointerCapture = () => {};
      window.f = (type, id, x, y, size = 42, first = false) => v.dispatchEvent(new PointerEvent('pointer' + type, { bubbles: true, pointerType: 'touch', pointerId: id, isPrimary: first, clientX: x, clientY: y, width: size, height: size }));
      window.nap = (t) => new Promise((r) => setTimeout(r, t)); window.line = async (id, x, y, size) => { for (let i = 1; i <= 10; i++) { f('move', id, x + i * 30, y, size); await nap(12); } };
      window.now = () => ({ strokes: quantelish.doc.undoStack.length, x: Math.round(quantelish.view.tx), y: Math.round(quantelish.view.ty), z: Math.round(quantelish.view.s * 200) }); })()`);
    const still = { x: 0, y: 0, z: 100 }, check = async (what, strokes, code) => assert.deepEqual(await p.run(`(async () => { ${code}; await nap(40); return now(); })()`), { strokes, ...still }, what);
    await check('the palm lands while a finger is painting', 1, `f('down', 1, 300, 400, 42, true); await line(1, 300, 400); await line(1, 600, 420); f('down', 2, 700, 800, 63); f('move', 2, 720, 820, 180); await line(1, 900, 440); f('cancel', 2, 720, 820, 180); f('up', 1, 1200, 440)`);
    await check('the palm is resting first, and stays', 2, `f('down', 3, 700, 850, 167, true); f('down', 4, 800, 880, 125); f('cancel', 4, 800, 880, 125); await nap(260); f('down', 5, 300, 500); await line(5, 300, 500); f('up', 5, 600, 500); f('cancel', 3, 700, 850, 167)`);
    await check('a palm alone', 2, `f('down', 6, 700, 850, 188, true); f('move', 6, 703, 852, 209); await nap(100); f('cancel', 6, 703, 852, 209)`);
    await check('a palm that lands small and spreads', 2, `f('down', 7, 700, 850, 42, true); f('move', 7, 702, 851, 125); await nap(60); f('cancel', 7, 702, 851, 125)`);
    await check('two bits of palm at once', 2, `f('down', 8, 700, 850, 63, true); f('down', 9, 780, 870, 63); await nap(30); f('move', 8, 740, 880, 63); f('move', 9, 820, 900, 84); await nap(50); f('cancel', 8, 740, 880, 63); f('cancel', 9, 820, 900, 84)`);
    // while a thumb still paints, with a drag or a tap
    await check('a flat thumb, dragged', 3, `f('down', 10, 300, 600, 146, true); await line(10, 300, 600, 146); f('up', 10, 600, 600, 146)`);
    await check('a flat thumb, tapped', 4, `f('down', 11, 400, 700, 146, true); await nap(60); f('up', 11, 400, 700, 146)`);
    // and finger and thumb still pinch
    const v = await p.run(`(async () => { f('down', 12, 600, 500, 146, true); await nap(60); f('down', 13, 700, 500, 63); for (let i = 1; i <= 12; i++) { f('move', 12, 600 - i * 10, 500, 146); f('move', 13, 700 + i * 10, 500, 63); await nap(16); } f('up', 12, 480, 500); f('up', 13, 820, 500); await nap(40); return now(); })()`);
    assert.ok(v.z > 180 && v.strokes === 4, 'a pinch with a flat thumb zooms: ' + JSON.stringify(v));
  },

  async 'an imported image sets the size of the page'(p) {
    await tab(p, 'picture');
    const bring = async (w, h, name) => {
      await p.run(`(async () => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d'); g.fillStyle = '#2048c8'; g.fillRect(0, 0, ${w}, ${h}); g.fillStyle = '#f4d030'; g.fillRect(${w} / 2, 0, ${w}, ${h});
        const t = new DataTransfer(); t.items.add(new File([await new Promise((r) => c.toBlob(r))], '${name}.png', { type: 'image/png' })); const f = document.querySelector('#file'); f.files = t.files; f.dispatchEvent(new Event('change')); })()`);
      await p.until(`quantelish.file?.name === '${name}' && quantelish.file.count === 1 && !quantelish.busy && !quantelish.doc.meta.dirty`, 'the import, saved as revision 1');
      return p.run('[quantelish.doc.w, quantelish.doc.h]');
    };
    assert.deepEqual(await bring(300, 200, 'small'), [300, 200]); assert.equal(await value(p, 'zoom'), '100%', 'a small one at its real size');
    assert.deepEqual([await pixel(p, 10, 10), await pixel(p, 290, 190)], [[32, 72, 200, 255], [244, 208, 48, 255]], 'edge to edge');
    // the restore brush goes back to the image: at once, after the app is reopened, and from revision 1 after a save
    const red = () => stroke(p, 'paint', { r: 220, g: 30, b: 30 }, [[10, 100], [290, 100]]), restored = async (when) => {
      await stroke(p, 'restore', BLUE, [[10, 100], [290, 100]], { size: 90 }); assert.deepEqual(await pixel(p, 50, 100), [32, 72, 200, 255], when); };
    await red(); await restored('at once');
    await red(); await sleep(1800); await p.open(); await p.until('quantelish.doc.meta.dirty', 'the draft'); await red(); await restored('after reopening');
    await red(); await tab(p, 'picture'); await act(p, 'save'); await p.until('quantelish.file.count === 2 && !quantelish.busy');
    await p.click('[data-val="revision"]', 0.06); await p.until('quantelish.doc.meta.rev === 1 && !quantelish.busy'); assert.deepEqual(await pixel(p, 50, 100), [32, 72, 200, 255], 'the untouched image is still there');
    assert.deepEqual(await bring(4032, 3024, 'photo'), [4032, 3024], 'a 12-megapixel photo comes in whole');
    await act(p, 'new'); await p.until(`quantelish.doc.w === 2732`, 'a new picture to be screen-sized again');
    await bring(6000, 4000, 'huge').then(([w, h]) => { assert.ok(w * h <= 12.7e6); near(w / h, 1.5, 0.002, 'the shape of a scaled one'); });
  },

  async 'the about screen opens from the badge and closes every way'(p) {
    const open = () => p.run(`document.querySelector('#about').open`);
    for (const leave of [() => p.click('#about [data-close]'), () => p.clickAt(20, 500), () => p.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })]) {
      await p.click('.badge'); assert.ok(await open()); await leave(); await sleep(60); assert.ok(!(await open()), 'closed');
    }
    await p.click('.badge');
    await p.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: '4', code: 'Digit4' }); assert.equal(await p.run('quantelish.state.tool'), 'paint', 'shortcuts rest while it is open');
    const { version } = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../package.json', import.meta.url), 'utf8'));
    assert.ok(`Version ${version}`.startsWith(await p.run(`document.querySelector('#about .version').textContent`)), 'the version matches package.json');
    for (const [w, h] of [[1194, 834], [834, 1194], [390, 800]]) { await p.size(w, h);
      const r = await p.run(`(() => { const r = document.querySelector('#about .card').getBoundingClientRect(); return [r.left, r.top, innerWidth - r.right, innerHeight - r.bottom]; })()`); assert.ok(r.every((v) => v >= 0), `fits ${w} x ${h}: ${r}`); }
    assert.equal(await p.run('quantelish.doc.undoStack.length'), 0, 'nothing was painted behind it');
  },

  async 'zoom: 1% to 1000% with 100% in the middle'(p) {
    const fill = () => p.run(`parseFloat(document.querySelector('.zoom').style.getPropertyValue('--p'))`);
    assert.equal(await value(p, 'zoom'), '100%'); assert.equal(await fill(), 50);
    for (let i = 0; i < 9; i++) await p.click('.zoom', 0.9);
    assert.equal(await value(p, 'zoom'), '1000%'); assert.equal(await fill(), 100);
    for (let i = 0; i < 15; i++) await p.click('.zoom', 0.1);
    assert.equal(await value(p, 'zoom'), '1%');
    await sleep(450); await p.click('.zoom'); await p.click('.zoom');
    assert.equal(await value(p, 'zoom'), '100%', 'double-click fits');
  },

  async 'coloured sliders and colour areas give the colour you press'(p) {
    await tab(p, 'colour'); const state = () => p.run('({ c: quantelish.state.colour, n: quantelish.state.stack.length })');
    const close = (a, b, what, by = 6) => assert.ok(['r', 'g', 'b'].every((k, i) => Math.abs(a[k] - b[i]) <= by), `${what}: got ${JSON.stringify(a)}, showed ${b}`);
    await act(p, 'mode'); assert.equal(await p.run(`document.querySelector('[data-mode]').textContent`), 'coloured');
    let n = (await state()).n;
    await p.click('[data-val="red"]', 0.75); let s = await state(); near(s.c.r, 193, 3, 'three quarters along red'); assert.equal(s.n, n + 1, 'one press, one colour on the stack');
    await p.click('[data-val="bri"]', 0.02); await p.click('[data-val="bri"]', 0.99); assert.equal(Math.max(...Object.values((await state()).c)), 255, 'both ends can be reached');
    // dragging ends where the finger does
    const r = await p.run(`(() => { const b = document.querySelector('[data-val="green"]').getBoundingClientRect(); return [b.left, b.width, b.top + 17]; })()`);
    n = (await state()).n; await p.drag([r[0] + 20, r[2]], [r[0] + r[1] / 3, r[2]], [r[0] + r[1] / 2, r[2]]); s = await state(); near(s.c.g, 128, 3, 'half way along green'); assert.equal(s.n, n + 1, 'a drag is one colour too');
    await act(p, 'mode');
    for (const system of ['hsb', 'hwb', 'cmyk', 'oklch']) {
      assert.equal(await p.run('quantelish.state.system'), system);
      await p.click('input.hex'); await p.type('#2878BE', 'Enter');
      for (const area of [system, 'rgb']) for (const [x, y] of [[0.46, 0.45], [0.3, 0.8], [0.7, 0.4], [0.03, 0.95]]) { // clear of the gaps between a chart's tiles
        const [X, Y, ...shown] = await p.run(`(() => { const e = document.querySelector('[data-area="${area}"]'), b = e.getBoundingClientRect(), c = e.querySelector('canvas'), d = c.getContext('2d').getImageData(Math.min(c.width - 1, c.width * ${x}), Math.min(c.height - 1, c.height * ${y}), 1, 1).data; return [b.left + b.width * ${x}, b.top + b.height * ${y}, ...d]; })()`);
        await p.clickAt(X, Y); const { c } = await state();
        const ring = await p.run(`(() => { const b = document.querySelector('[data-area="${area}"] i').getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`);
        near(ring[0], X, 7, `${area}: the ring is under the finger across`);
        if (shown[3] === 255) { close(c, shown, `${area} at ${x}, ${y}`, 12); near(ring[1], Y, 7, `${area}: and down`); }
        else if (!shown[3]) assert.ok(ring[1] > Y, `${area}: where there's no such colour, the ring stops at the edge`);
      }
      for (const [w, h] of await p.run(`[...document.querySelectorAll('#cmds > *')].map((e) => { const a = e.getBoundingClientRect(), g = document.querySelector('#cmds').getBoundingClientRect(); return [a.width, a.right <= g.right && a.bottom <= g.bottom]; })`)) assert.ok(w > 80 && h, `${system}: laid out inside its column`);
      await act(p, 'system');
    }
    await act(p, 'mode'); await act(p, 'mode'); assert.equal(await value(p, 'red'), String((await state()).c.r), 'back to plain sliders');
  },

  async 'the hex field: type, copy, and it keeps up with the sliders'(p) {
    await tab(p, 'colour'); const hex = () => p.run(`document.querySelector('input.hex').value`), colour = () => p.run('JSON.stringify(quantelish.state.colour)'), n = () => p.run('quantelish.state.stack.length');
    const picked = () => p.run('getSelection().toString()');
    await p.click('input.hex'); assert.equal(await picked(), '#D62828', 'a click selects the whole code, ready to copy or replace');
    const start = await n(); await p.cdp('Input.insertText', { text: '#12' }); assert.equal(await hex(), '#12', 'what is typed shows');
    await p.cdp('Input.insertText', { text: '3ABC' }); assert.equal(await hex(), '#123ABC'); assert.equal(await colour(), '{"r":18,"g":58,"b":188}', 'a whole code works at once'); assert.equal(await n(), start, 'but is not on the stack yet');
    await p.run(`quantelish.setColour({ r: 1, g: 2, b: 3 })`); assert.equal(await hex(), '#010203', 'a change from elsewhere shows, even with the field in use');
    await p.run(`document.querySelector('input.hex').select()`); await p.type('40a048', 'Enter'); assert.equal(await hex(), '#40A048', 'tidied up'); assert.equal(await n(), start + 1);
    await p.click('input.hex'); await p.type('ffffff', 'Escape'); assert.equal(await hex(), '#40A048', 'Escape goes back');
    await p.click('input.hex'); await p.type('zzz', 'Enter'); assert.equal(await hex(), '#40A048', 'nonsense is ignored');
    await p.click('input.hex'); await p.click('[data-val="green"]', 0.95); assert.equal(await hex(), '#40A148', 'a slider updates it');
  },

  async 'colours can be picked from an image of your own'(p) {
    await tab(p, 'colour'); await p.run(`quantelish.state.sliders = 'space'`); await act(p, 'mode');
    assert.ok(await p.run(`!!document.querySelector('.well.empty') && !!document.querySelector('[data-act="wellimport"]')`), 'it asks for an image');
    const bring = (w, h) => p.run(`(async () => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d'); g.fillStyle = '#2048c8'; g.fillRect(0, 0, ${w}, ${h}); g.fillStyle = '#f4d030'; g.fillRect(${w} / 2, 0, ${w}, ${h});
      const t = new DataTransfer(); t.items.add(new File([await new Promise((r) => c.toBlob(r))], 'a.png', { type: 'image/png' })); const f = document.querySelector('#wellfile'); f.files = t.files; f.dispatchEvent(new Event('change')); })()`);
    const boxes = () => p.run(`['.well', '[data-val="red"]', '.chip-cur'].map((s) => { const b = document.querySelector(s).getBoundingClientRect(); return [b.left, b.top, b.width, b.height].map(Math.round); })`);
    const pick = async (x) => { const [w] = await boxes(); await p.clickAt(w[0] + w[2] * x, w[1] + w[3] / 2); return p.run(`document.querySelector('input.hex').value`); };
    let last;
    for (const [w, h] of [[300, 300], [1200, 800], [200, 800]]) {
      await bring(w, h); await p.until(`!document.querySelector('.well.empty') && Math.abs(document.querySelector('.well canvas').clientWidth / document.querySelector('.well canvas').clientHeight - ${w / h}) < 0.02`, 'the image at its own shape');
      const [well, red, chip] = await boxes(); assert.equal(well[3], 145, 'the full height'); assert.ok(red[0] >= well[0] + well[2] && red[0] - well[0] - well[2] < 8 && chip[0] > red[0], 'the rest sits beside it');
      if (last) assert.ok(Math.sign(red[0] - last) === Math.sign(well[2] - last + well[0]) , 'and moves with its width'); last = red[0];
      assert.equal(await pick(0.2), '#2048C8'); assert.equal(await pick(0.8), '#F4D030');
      assert.ok(await p.run(`[...document.querySelectorAll('#sub .cell')].every((e) => e.scrollWidth <= e.clientWidth + 1)`), 'the mode button fits its label');
      assert.ok(await p.run(`!document.querySelector('.well i').hidden`)); await p.click('[data-val="red"]', 0.3); assert.ok(await p.run(`document.querySelector('.well i').hidden`), 'the ring goes once the colour is another');
    }
    assert.equal(await p.run('quantelish.doc.undoStack.length'), 0); await sleep(500); await p.open(); await p.until(`!document.querySelector('.well.empty')`, 'the image to still be there next time');
  },

  async 'usage: only colours in the picture can be picked'(p) {
    const paints = { '#D62828': [300, { r: 214, g: 40, b: 40 }], '#2048C8': [600, { r: 32, g: 72, b: 200 }], '#F4D030': [900, { r: 244, g: 208, b: 48 }], '#808080': [1200, { r: 128, g: 128, b: 128 }] }, names = Object.keys(paints);
    for (const [y, c] of Object.values(paints)) await stroke(p, 'paint', c, [[300, y], [1800, y]], { softness: 0.5 });
    const hex = () => p.run(`document.querySelector('input.hex').value`), mode = (m) => p.run(`quantelish.state.sliders = '${m}'; document.querySelector('#cats [data-cat="colour"]').click()`);
    await tab(p, 'colour'); await p.click('input.hex'); await p.type('#123456', 'Enter');
    await act(p, 'usage'); assert.ok(await p.run(`document.querySelector('[data-act="usage"]').classList.contains('on')`));
    for (const m of ['sliders', 'coloured', 'space']) for (let i = 0; i < 4; i++) {
      await mode(m); const system = await p.run('quantelish.state.system');
      const at = await p.run(`[...document.querySelectorAll('#cmds .area, #cmds .val')].map((e) => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height, e.dataset.area || e.dataset.val]; })`);
      const got = new Set();
      for (const [x, y, w, h, name] of at) for (const f of [0.05, 0.2, 0.4, 0.6, 0.8, 0.95]) {
        if (m === 'sliders') await p.drag([x + w / 2, y + h / 2], [x + w / 2 + 6, y + h / 2], [x + w * f, y + h / 2]); else await p.clickAt(x + w * f, y + h * f);
        const c = await hex(); if (c !== '#123456') { assert.ok(names.includes(c), `${m}, ${system}, ${name}: ${c} isn't in the picture`); got.add(c); }
      }
      if (m !== 'space') assert.ok(got.size >= 3, `${m}, ${system}: other used colours can be reached, got ${[...got]}`);
      else for (const area of [system, 'rgb']) {
        const spots = await p.run(`(() => { const e = document.querySelector('[data-area="${area}"]'), b = e.getBoundingClientRect(); return e.spots.map(([x, y]) => [b.left + e.clientLeft + x, b.top + e.clientTop + y]); })()`);
        assert.ok(spots.length >= (['rgb', 'cmyk'].includes(area) ? 4 : 1), `${area} shows them`); for (const s of spots.slice(0, 1)) { await p.clickAt(...s); assert.ok(names.includes(await hex()), `${area}: a used colour can be pressed`); }
      }
      await act(p, 'system');
    }
    // in space every used colour is there to press, and empty parts do nothing
    await mode('space'); const spots = await p.run(`(() => { const e = document.querySelector('[data-area="rgb"]'), b = e.getBoundingClientRect(); return e.spots.map(([x, y]) => [b.left + e.clientLeft + x, b.top + e.clientTop + y]); })()`);
    assert.equal(spots.length, 4); const each = []; for (const s of spots) { await p.clickAt(...s); each.push(await hex()); } assert.deepEqual(each.sort(), names.sort());
    const last = await hex(), empty = await p.run(`(() => { const e = document.querySelector('[data-area="rgb"]'), b = e.getBoundingClientRect(); for (let y = 4; y < b.height; y += 4) for (let x = 4; x < b.width; x += 4) if (e.spots.every(([X, Y]) => Math.hypot(X - x, Y - y) > 30)) return [b.left + x, b.top + y]; })()`);
    await p.clickAt(...empty); assert.equal(await hex(), last, 'a press on the grey changes nothing');
    // new paint turns up by itself; ‹ and › step from one used value to the next; off puts everything back
    await stroke(p, 'paint', { r: 64, g: 160, b: 72 }, [[300, 1500], [1800, 1500]]); await p.until(`document.querySelector('[data-area="rgb"]').spots.length === 5`, 'the new colour');
    await mode('sliders'); await p.click('input.hex'); await p.type('#2048C8', 'Enter'); await p.click('[data-val="red"]', 0.95); assert.equal(await value(p, 'red'), '64');
    await p.click('[data-val="red"]', 0.95); assert.equal(await value(p, 'red'), '128'); await p.click('[data-val="red"]', 0.05); assert.equal(await value(p, 'red'), '64');
    await act(p, 'usage'); await p.click('[data-val="red"]', 0.95); assert.equal(await value(p, 'red'), '65', 'off again, every value can be had');
    await mode('coloured'); await p.click('[data-val="blue"]', 0.99); assert.equal(await value(p, 'blue'), '255');
  },

  async 'the third button suits the mode, and usage is last'(p) {
    const third = () => p.run(`[...document.querySelectorAll('#sub > *')].map((e) => e.dataset.act || '').join()`);
    await p.run(`quantelish.state.sliders = 'sliders'`); await tab(p, 'colour');
    for (const want of ['system,mode,,usage', 'system,mode,,usage', 'system,mode,viz,usage', 'system,mode,wellimport,usage', 'system,mode,,usage']) {
      assert.equal(await third(), want); assert.ok(await p.run(`[...document.querySelectorAll('#sub .cell')].every((e) => e.scrollWidth <= e.clientWidth + 1)`), 'labels fit'); await act(p, 'mode');
    }
  },

  async 'RGB and CMYK as a cube, peeled and cut'(p) {
    await p.run(`Object.assign(quantelish.state, { sliders: 'space', system: 'cmyk' })`); await tab(p, 'colour');
    const hex = () => p.run(`document.querySelector('input.hex').value`), type = async (c) => { await p.click('input.hex'); await p.type(c, 'Enter'); };
    const box = (s) => p.run(`(() => { const e = document.querySelector('${s}'), b = e.getBoundingClientRect(); return [b.left + 1, b.top + 1, e.clientWidth, e.clientHeight]; })()`);
    const ring = (s) => p.run(`(() => { const e = document.querySelector('${s}'), b = e.getBoundingClientRect(); return [b.left + 1 + parseFloat(e.style.getPropertyValue('--x')), b.top + 1 + parseFloat(e.style.getPropertyValue('--y'))]; })()`);
    const shown = (s, x, y) => p.run(`(() => { const c = document.querySelector('${s} canvas'), b = c.getBoundingClientRect(); return [...c.getContext('2d').getImageData((${x} - b.left) / b.width * c.width, (${y} - b.top) / b.height * c.height, 1, 1).data]; })()`);
    const rgb = () => p.run(`(({ r, g, b }) => [r, g, b])(quantelish.state.colour)`), close = (a, b, by, why) => a.slice(0, 3).forEach((v, i) => near(v, b[i], by, why + ': ' + a + ' / ' + b));
    const label = (n, w) => p.run(`document.querySelector('[data-cube="${n}"] .${w}').textContent`);
    assert.ok(await p.run(`document.querySelectorAll('.chart').length === 2 && !document.querySelector('.cube')`), 'the chart to begin with');
    for (const [viz, names] of [['peeled', ['bright', 'K']], ['cut', ['light', 'ink']]]) {
      await act(p, 'viz'); assert.equal(await p.run(`document.querySelector('[data-viz]').textContent`), viz);
      assert.deepEqual([await label('rgb', 'lab'), await label('cmyk', 'lab')], names);
      for (const n of ['rgb', 'cmyk']) {
        const solid = `[data-cube="${n}"] .solid`, depth = `[data-cube="${n}"] .depth`;
        // any colour has its place: the ring is on it, and pressing there gives it back
        for (const c of ['#D6A040', '#2048C8', '#30A050', '#808080', '#C83080']) {
          await type(c); const want = await rgb(), at = await ring(solid); close(await shown(solid, ...at), want, 8, `${viz} ${n} shows ${c} under the ring`);
          await p.clickAt(...at); close(await rgb(), want, 8, `${viz} ${n} gives ${c}`);
        }
        // all over the box, you get what you press; off the cube, the nearest
        const [x, y, w, h] = await box(solid);
        for (const [u, v] of [[0.5, 0.5], [0.4, 0.35], [0.62, 0.6], [0.45, 0.7], [0.02, 0.02], [0.98, 0.98]]) {
          const seen = await shown(solid, x + w * u, y + h * v); await p.clickAt(x + w * u, y + h * v);
          if (seen[3] === 255) close(await rgb(), seen, 4, `${viz} ${n} at ${u}, ${v}`); else assert.equal(seen[3], 0);
        }
        // the slider goes all the way to black and white, and comes back to the same colour
        await type('#D6A040'); const [X, Y, W, H] = await box(depth), was = await rgb(), num = await label(n, 'num'), y0 = Y + H * (viz === 'peeled' ? 0.2 : 0.4);
        await p.clickAt(X + W / 2, y0); const there = await rgb(); await p.clickAt(X + W / 2, Y + H - 1); assert.equal(await hex(), '#000000');
        await p.clickAt(X + W / 2, y0); assert.deepEqual(await rgb(), there, 'back up from black'); assert.notEqual(num, ''); assert.notDeepEqual(there, was);
        if (viz === 'cut') { await p.clickAt(X + W / 2, Y); assert.equal(await hex(), '#FFFFFF'); }
      }
    }
    // K is K
    await act(p, 'viz'); await act(p, 'viz'); await type('#804020'); assert.equal(await label('cmyk', 'num'), Math.round(await p.run('quantelish.state.cv.key')) + '%');
    // and usage keeps to used colours here too
    for (const [y, c] of [[300, { r: 214, g: 40, b: 40 }], [600, { r: 32, g: 72, b: 200 }], [900, { r: 244, g: 208, b: 48 }]]) await stroke(p, 'paint', c, [[300, y], [1800, y]], { softness: 0.5 });
    await tab(p, 'colour'); await act(p, 'usage'); const used = ['#D62828', '#2048C8', '#F4D030'];
    for (let i = 0; i < 2; i++) { const got = new Set(); for (const n of ['rgb', 'cmyk']) { const [X, Y, W, H] = await box(`[data-cube="${n}"] .depth`), [x, y, w, h] = await box(`[data-cube="${n}"] .solid`);
      for (const f of [0.02, 0.1, 0.2, 0.35, 0.5, 0.65, 0.8]) { await p.clickAt(X + W / 2, Y + H * f); const a = await hex(); assert.ok(used.includes(a) || a === '#804020', a); got.add(a); await p.clickAt(x + w * f, y + h * f); assert.ok([...used, '#804020'].includes(await hex())); } }
      assert.ok(used.every((c) => got.has(c)), 'every used colour can be reached: ' + [...got]); await act(p, 'viz'); }
  },

  async 'random: an endless sheet, dragged along and picked from'(p) {
    await p.run(`quantelish.state.sliders = 'image'`); await tab(p, 'colour'); await act(p, 'mode');
    const at = () => p.run(`(() => { const c = document.querySelector('.drift canvas'), b = c.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; })()`), [x, y, w, h] = await at(), s = h / 4, dpr = await p.run('devicePixelRatio'); // the browser divides a simulated wheel by that
    const row = (from = 0) => p.run(`(() => { const c = document.querySelector('.drift canvas'), g = c.getContext('2d'), k = c.width / c.clientWidth, o = []; for (let i = 0; i < 8; i++) o.push([...g.getImageData((${from} + i * ${s} + ${s} / 2) * k, ${s} * 1.5 * k, 1, 1).data.slice(0, 3)].join()); return o; })()`);
    const colour = () => p.run(`(({ r, g, b }) => [r, g, b].join())(quantelish.state.colour)`), stack = () => p.run('quantelish.state.stack.length');
    const first = await row(); assert.ok(new Set(first).size > 5, 'different colours');
    // a press picks exactly what's there, and the stack remembers it
    const n = await stack(); await p.clickAt(x + s * 2.5, y + s * 1.2); assert.equal(await colour(), first[2]); assert.equal(await stack(), n + 1);
    // a drag moves the sheet and picks nothing; dragging back finds the same colours, both ways from the start
    for (const way of [1, -1]) {
      const a = [x + w / 2 - way * s * 2, y + h / 2], b = [a[0] + way * s * 4, a[1]];
      for (let i = 0; i < 3; i++) { await p.drag(a, b); await sleep(100); } const there = await row(); assert.notDeepEqual(there, first); assert.equal(await colour(), first[2], 'nothing picked');
      for (let i = 0; i < 3; i++) { await p.drag(b, a); await sleep(100); } await p.run('0');
    }
    // the wheel moves it too, and the menu stays where it was
    let before = await row(); for (let i = 0, was; i < 60 && String(was) !== String(before); i++) { await sleep(150); was = before; before = await row(); } // let it glide to a stop
    const left = await p.run(`document.querySelector('#mid').scrollLeft`);
    await p.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x + 50, y: y + 50, deltaX: 3 * s * dpr, deltaY: 0 }); await sleep(100); assert.equal((await row())[0], before[3]);
    await p.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x + 50, y: y + 50, deltaX: -3 * s * dpr, deltaY: 0 }); await sleep(100); assert.deepEqual(await row(), before, 'the same colours are still there'); assert.equal(await p.run(`document.querySelector('#mid').scrollLeft`), left);
    // a long way off in either direction, still lively, and neighbours are closer than strangers
    const r = await p.run(`(async () => { const { Drift } = await import('/js/drift.js'), d = new Drift(4), gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); let near = 0, far = 0, wide = 0, n = 0;
      for (let c = -3000; c < 3000; c++) for (let q = 0; q < 4; q++) { const a = d.at(c, q); if (a.some((v) => !(v >= 0 && v <= 255 && Number.isInteger(v)))) throw Error('not a colour: ' + a); near += gap(a, d.at(c + 1, q)); far += gap(a, d.at(c + 400, q)); wide += Math.max(...a) - Math.min(...a); n++; }
      return [near / n, far / n, wide / n]; })()`);
    assert.ok(r[0] < r[1] * 0.75, 'neighbours go together: ' + r); assert.ok(r[2] > 60, 'and it stays colourful: ' + r);
    await act(p, 'mode'); assert.ok(await p.run(`!document.querySelector('.drift') && !!document.querySelector('[data-val="red"]')`), 'back round to sliders');
  },

  async 'the colour image zooms and moves under two fingers'(p) {
    await p.cdp('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }); await p.size(744);
    await p.run(`quantelish.state.sliders = 'image'`); await tab(p, 'colour');
    // sixteen bands across, so what's under a point says where it is in the image
    await p.run(`(async () => { const c = document.createElement('canvas'); c.width = 1600; c.height = 800; const g = c.getContext('2d'); for (let i = 0; i < 16; i++) { g.fillStyle = 'rgb(' + i * 16 + ',100,50)'; g.fillRect(i * 100, 0, 100, 800); }
      const t = new DataTransfer(); t.items.add(new File([await new Promise((r) => c.toBlob(r))], 'a.png', { type: 'image/png' })); const f = document.querySelector('#wellfile'); f.files = t.files; f.dispatchEvent(new Event('change')); })()`);
    await p.until(`!document.querySelector('.well.empty') && document.querySelector('.well canvas').clientWidth > 250`); await p.run(`document.querySelector('#mid').scrollLeft = 120`); await sleep(100);
    const box = () => p.run(`(() => { const b = document.querySelector('.well').getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; })()`), scroll = () => p.run(`Math.round(document.querySelector('#mid').scrollLeft)`);
    const band = (x, y) => p.run(`(() => { const c = document.querySelector('.well canvas'), b = c.getBoundingClientRect(), d = c.getContext('2d').getImageData((${x} - b.left) / b.width * c.width, (${y} - b.top) / b.height * c.height, 1, 1).data; return Math.round(d[0] / 16); })()`);
    const two = async (a, b, steps = 10) => { const t = (type, f) => p.cdp('Input.dispatchTouchEvent', { type, touchPoints: f.map(([x, y], id) => ({ x, y, id })) }); await t('touchStart', [a[0]]); await t('touchStart', a);
      for (let i = 1; i <= steps; i++) { await t('touchMove', a.map(([x, y], k) => [x + (b[k][0] - x) * i / steps, y + (b[k][1] - y) * i / steps])); await sleep(16); } await t('touchEnd', []); await sleep(60); };
    let [x, y, w, h] = await box(); const cx = x + w / 2, cy = y + h / 2, s0 = await scroll(), under = await band(cx + 3, cy), stack = await p.run('JSON.stringify(quantelish.state.colour)');
    const wide = async () => { const [l, , W] = await box(); return (await band(l + W - 8, cy)) - (await band(l + 8, cy)); };
    assert.equal(await wide(), 15, 'all of it shows');
    await two([[cx - 20, cy], [cx + 20, cy]], [[cx - 80, cy], [cx + 80, cy]]);
    assert.ok(await wide() <= 7, 'pinched open'); near(await band(cx + 3, cy), under, 1, 'the middle stayed put'); assert.equal(await scroll(), s0, 'and the menu too'); assert.equal(await p.run('JSON.stringify(quantelish.state.colour)'), stack, 'nothing was picked');
    const was = await band(cx, cy); await two([[cx - 20, cy], [cx + 20, cy]], [[cx - 90, cy], [cx - 50, cy]]); assert.ok(await band(cx, cy) > was, 'a drag moves the image'); assert.equal(await scroll(), s0);
    const shown = await band(cx + 10, cy); await p.run(`document.querySelector('#mid').scrollLeft`); await p.clickAt(cx + 10, cy); near(await p.run('quantelish.state.colour.r') / 16, shown, 0.2, 'zoomed in, you still get the colour you press');
    await two([[cx - 90, cy], [cx + 90, cy]], [[cx - 8, cy], [cx + 8, cy]]); assert.equal(await wide(), 15, 'pinched shut, all of it shows again');
    await two([[cx - 20, cy], [cx + 20, cy]], [[cx - 60, cy], [cx - 20, cy]]); assert.ok(await scroll() > s0 + 20, 'and then a drag moves the menu');
    [x, y] = await box(); await p.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: x + 100, y: cy, deltaX: 0, deltaY: -160, modifiers: 2 }); await sleep(100); assert.ok(await wide() < 14, 'a trackpad pinch zooms too');
  },

  async 'the brush preview follows the zoom'(p) {
    await set(p, { tool: 'paint', size: 60 }); await tab(p, 'paint');
    const inked = async () => { await sleep(400); return p.run(`(() => { const c = document.querySelector('#detail .preview .s-layer'), d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] > 180 && d[i + 1] < 90 && d[i + 3] > 200) n++; return n; })()`); };
    const full = await inked(), key = (k) => p.cdp('Input.dispatchKeyEvent', { type: 'keyDown', key: k });
    await key('-'); await key('-'); assert.equal(await value(p, 'zoom'), '50%');
    near((await inked()) / full, 0.5, 0.15, 'half the zoom, half the width, from the keyboard');
    await key('0'); near((await inked()) / full, 1, 0.05, 'and back');
    await p.cdp('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 600, y: 500, deltaX: 0, deltaY: 140, modifiers: 2 });
    assert.ok((await inked()) < full * 0.9, 'by pinching a trackpad');
  },

  async 'colour systems agree, and the stack steps'(p) {
    await tab(p, 'colour');
    for (let i = 0; i < 4; i++) { assert.equal(await p.run(`document.querySelector('input.hex').value`), '#D62828'); await act(p, 'system'); }
    for (const c of ['#2048C8', '#40A048']) { await p.click('input.hex'); await p.type(c, 'Enter'); }
    const hex = () => p.run(`document.querySelector('.hexv').textContent + ' ' + document.querySelector('.pos').textContent`);
    assert.equal(await hex(), '#40A048 3 / 3');
    await act(p, 'back'); await act(p, 'back'); assert.equal(await hex(), '#D62828 1 / 3');
    await act(p, 'fwd'); assert.equal(await hex(), '#2048C8 2 / 3');
    await p.open(); assert.equal(await p.run('quantelish.state.si'), 1, 'a change made just before leaving is kept');
  },

  async 'memory: undo keeps to its budget, nothing leaks'(p) {
    await p.run(`(() => { let s = 9; window.rnd = () => (s = (s * 16807) % 2147483647) / 2147483647; })()`);
    const scribble = (n) => p.run(`(() => { const d = quantelish.doc, R = rnd; for (let i = 0; i < ${n}; i++) { const x = R() * d.w, y = R() * d.h, a = R() * 6.28;
      d.beginStroke({ tool: 'paint', size: 24, opacity: 1, softness: 0.25, colour: { r: R() * 255 | 0, g: R() * 255 | 0, b: R() * 255 | 0 } }, { x, y, pressure: 1 });
      for (let k = 1; k <= 12; k++) d.strokeTo({ x: x + Math.cos(a) * 40 * k, y: y + Math.sin(a) * 40 * k, pressure: 1 }); d.endStroke(); } })()`);
    await scribble(100);
    const each = await p.run('quantelish.doc.undoBytes / 100 / 1024');
    assert.ok(each < 250, `an undo step takes ${each.toFixed(0)} KB, expected under 250`);
    await p.run(`quantelish.doc.budget = 4e6`); await scribble(30);
    assert.ok(await p.run('quantelish.doc.undoBytes <= 4e6 && quantelish.doc.undoStack.length > 1'), 'old steps are dropped when the budget is full');
    const round = async () => {
      for (let i = 0; i < 8; i++) for (const t of ['paint', 'shapes', 'colour', 'picture']) await p.run(`document.querySelector('#cats [data-cat="${t}"]').click(); new Promise((r) => requestAnimationFrame(() => r()))`);
      for (let i = 0; i < 4; i++) { await p.run(`document.querySelector('#panel [data-act="pictures"]').click(); quantelish.palette.toggle()`); await sleep(60); }
      return p.heap();
    };
    await round(); const a = await round(), b = await round();
    near(b.Nodes, a.Nodes, 10, 'page elements'); near(b.JSEventListeners, a.JSEventListeners, 2, 'listeners');
    near(b.JSHeapUsedSize / 1e6, a.JSHeapUsedSize / 1e6, 1, 'heap in MB');
  },

  async 'still works when the browser allows no storage or workers'(p) {
    await p.cdp('Page.addScriptToEvaluateOnNewDocument', { source: `for (const k of ['indexedDB', 'localStorage']) Object.defineProperty(window, k, { get() { throw new Error('blocked'); } }); window.Worker = undefined;` });
    await p.open(); await tab(p, 'picture');
    await stroke(p, 'paint', BLUE, [[200, 300], [900, 300]]); await save(p);
    await stroke(p, 'paint', BLUE, [[200, 500], [900, 500]]); await save(p);
    assert.equal(await value(p, 'revision'), '2 of 2');
  },
};

const words = process.argv.slice(2), names = Object.keys(tests).filter((n) => !words.length || words.some((w) => n.includes(w)));
if (!names.length) { console.log('no test has those words in its name'); process.exit(1); }
const t0 = Date.now(), browser = await launch(new URL('..', import.meta.url).pathname), queue = [...names];
let failed = 0;
const worker = async () => {
  for (let name; (name = queue.shift());) {
    const t = Date.now();
    let p, error;
    try {
      p = await browser.page();
      await Promise.race([tests[name](p), sleep(40000).then(() => { throw new Error('took more than 40 seconds'); })]);
      if (p.errors.length) throw new Error('errors on the page:\n' + p.errors.join('\n'));
    } catch (e) { error = e; failed++; }
    console.log(`${error ? 'FAIL' : ' ok '}  ${name}  (${((Date.now() - t) / 1000).toFixed(1)}s)${error ? '\n      ' + (error.stack || error).split('\n').slice(0, 6).join('\n      ') : ''}`);
    await p?.close().catch(() => {});
  }
};
await Promise.all(Array.from({ length: 4 }, worker));
await browser.close();
console.log(`\n${names.length - failed} of ${names.length} passed in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
process.exit(failed ? 1 : 0);
