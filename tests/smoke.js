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
    for (const tool of ['paint', 'airbrush', 'chalk', 'pencil', 'wash', 'smudge', 'restore', 'eraser']) for (const pigment of [false, true]) {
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
    const left = await p.run(`new Promise((r) => { indexedDB.open('quantelish').onsuccess = (e) => { e.target.result.transaction('revs').objectStore('revs').getAllKeys().onsuccess = (g) => r(g.target.result.length); }; })`);
    assert.equal(left, 2, 'deleting a file deletes its revisions');
  },

  async 'the mixing area survives resizing and reloading'(p) {
    const paint = `(() => { const m = quantelish.palette.mix; if (!m) return 0; return m.bctx.getImageData(0, 0, m.w, m.h).data.filter((v, i) => i % 4 === 3 && v > 127).length; })()`;
    const show = async () => { await p.click('#persist [data-act="palette"]'); await sleep(350); };
    await show(); await set(p, { tool: 'wash', size: 40 }); // a tool that can't work there must still paint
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
    v = await move(15, (t) => [[600 - 100 * t, 500], [700 + 100 * t, 500]]); near(v.z, 225, 30, 'a pinch zooms, less the little it takes to tell it from a drag');
    v = await move(60, (t) => [[550 + 60 * t, 500], [750 - 60 * t, 500]]); assert.ok(v.z < 200, 'so does a slow one');
    const z = v.z; v = await move(15, (t) => [[600, 500], [700 + 150 * t, 500]]); assert.ok(v.z > z * 1.5, 'and one with the thumb held still');
    assert.equal(await p.run('quantelish.doc.undoStack.length'), 0, 'none of it painted');
  },

  async 'an imported image sets the size of the page'(p) {
    await tab(p, 'picture');
    const bring = async (w, h, name) => {
      await p.run(`(async () => { const c = document.createElement('canvas'); c.width = ${w}; c.height = ${h}; const g = c.getContext('2d'); g.fillStyle = '#2048c8'; g.fillRect(0, 0, ${w}, ${h}); g.fillStyle = '#f4d030'; g.fillRect(${w} / 2, 0, ${w}, ${h});
        const t = new DataTransfer(); t.items.add(new File([await new Promise((r) => c.toBlob(r))], '${name}.png', { type: 'image/png' })); const f = document.querySelector('#file'); f.files = t.files; f.dispatchEvent(new Event('change')); })()`);
      await p.until(`quantelish.doc.meta.dirty && document.querySelector('#docname').textContent === '${name}'`, 'the import');
      return p.run('[quantelish.doc.w, quantelish.doc.h]');
    };
    assert.deepEqual(await bring(300, 200, 'small'), [300, 200]); assert.equal(await value(p, 'zoom'), '100%', 'a small one at its real size');
    assert.deepEqual([await pixel(p, 10, 10), await pixel(p, 290, 190)], [[32, 72, 200, 255], [244, 208, 48, 255]], 'edge to edge');
    // the restore brush goes back to the image, not to bare paper
    await stroke(p, 'paint', { r: 220, g: 30, b: 30 }, [[10, 100], [290, 100]]); await stroke(p, 'restore', BLUE, [[10, 100], [290, 100]], { size: 90 });
    assert.deepEqual(await pixel(p, 50, 100), [32, 72, 200, 255]);
    await act(p, 'save'); await p.until('quantelish.file?.count === 1', 'a save that needs no name'); assert.equal(await p.run('quantelish.file.w'), 300);
    assert.deepEqual(await bring(4032, 3024, 'photo'), [4032, 3024], 'a 12-megapixel photo comes in whole');
    await act(p, 'new'); await answer(p, 'alt'); await p.until(`quantelish.doc.w === 2732`, 'a new picture to be screen-sized again');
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

  async 'colour systems agree, and the stack steps'(p) {
    await tab(p, 'colour');
    for (let i = 0; i < 4; i++) { assert.equal(await p.run(`document.querySelector('[data-act="hex"]').textContent`), '#D62828'); await act(p, 'system'); }
    for (const c of ['#2048C8', '#40A048']) { await act(p, 'hex'); await p.run(`document.querySelector('.hexin').select()`); await p.type(c, 'Enter'); }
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
