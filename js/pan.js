// Sideways panning for a strip that may be wider than its window (the menu, the mixing area).
//
//   two fingers            → pan, wherever they land, even on a slider or on wet paint,
//                            unless the first is already busy: then the second is a resting hand
//   one finger             → never pans; it belongs to whatever is under it
//   trackpad, mouse wheel  → pan; wheel down goes right
//
// The strip's parent gets --more-l / --more-r, 0 to 1: how much of the edge shadow to show.
// They follow the scroll position itself, so the last stretch of a pan draws the shadow in.

const RAMP = 48; // px from the end over which the shadow comes and goes

export function pannable(view, { cancel = () => {}, skip = () => false, skipWheel = () => false } = {}) {
  const frame = view.parentElement, touches = new Map();
  let pan = null, trail = [], raf = 0, ended = -1e4;
  const room = () => view.scrollWidth - view.clientWidth;

  const edges = () => {
    const show = (px) => (px < 1 ? 0 : Math.min(1, px / RAMP)).toFixed(3); // under 1px is rounding
    frame.style.setProperty('--more-l', show(view.scrollLeft));
    frame.style.setProperty('--more-r', show(room() - view.scrollLeft));
  };
  view.addEventListener('scroll', edges);
  // the window or anything in the strip changing size can change how much is hidden
  const sizes = new ResizeObserver(edges);
  for (const el of [view, ...view.children]) sizes.observe(el);

  view.addEventListener('wheel', (e) => {
    if (e.ctrlKey || skipWheel(e)) return;
    e.preventDefault();
    const d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    view.scrollLeft += d * (e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? view.clientWidth : 1);
  }, { passive: false });

  const middle = () => [...touches.values()].reduce((s, t) => s + t.x, 0) / touches.size;
  const grip = () => {
    pan = { x: middle(), from: view.scrollLeft };
    for (const t of touches.values()) t.panned = true;
  };

  // Capturing, so a second finger is seen here before whatever it lands on.
  view.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'touch' || skip(e)) return;
    cancelAnimationFrame(raf);
    if (e.isPrimary) { touches.clear(); pan = null; } // a first finger: forget any whose lifting we missed
    const [first] = touches.values();
    if (first && touches.size === 1 && !pan && first.far > 10 && performance.now() - first.t > 200) { e.stopPropagation(); return; }
    touches.set(e.pointerId, { x: e.clientX, x0: e.clientX, y0: e.clientY, t: performance.now(), far: 0 });
    if (touches.size > 1 && room() > 0) {
      if (!pan) cancel(); // whatever the first finger had started
      trail = []; grip();
    }
    if (pan) e.stopPropagation();
  }, true);
  view.addEventListener('pointermove', (e) => {
    const t = touches.get(e.pointerId);
    if (!t) return;
    t.x = e.clientX;
    t.far = Math.max(t.far, Math.hypot(e.clientX - t.x0, e.clientY - t.y0));
    if (!pan) return;
    e.stopPropagation();
    view.scrollLeft = pan.from - (middle() - pan.x);
    trail.push([performance.now(), view.scrollLeft]);
  }, true);
  const up = (e) => {
    const t = touches.get(e.pointerId);
    touches.delete(e.pointerId);
    if (t?.panned) ended = performance.now();
    if (!pan) return;
    if (touches.size > 1) { grip(); return; }
    pan = null; // down to one finger: that's the end of it
    // glide on at the speed of the last moment; holding still before letting go stops it dead
    trail = trail.filter(([t]) => ended - t < 80);
    if (trail.length < 2) return;
    const [t0, x0] = trail[0], [, x1] = trail.at(-1);
    let last = ended, speed = (x1 - x0) / Math.max(16, ended - t0);
    const glide = (now) => {
      view.scrollLeft += speed * (now - last);
      speed *= 0.996 ** (now - last); last = now;
      if (Math.abs(speed) > 0.02) raf = requestAnimationFrame(glide);
    };
    raf = requestAnimationFrame(glide);
  };
  addEventListener('pointerup', up, true);
  addEventListener('pointercancel', up, true);
  // a pan that ends on a button isn't a tap on it
  view.addEventListener('click', (e) => {
    if (performance.now() - ended < 300) { e.stopPropagation(); e.preventDefault(); }
  }, true);

  // Bring an element into the window, if it isn't already.
  const reveal = (el) => {
    if (!el) return;
    const a = el.getBoundingClientRect(), b = view.getBoundingClientRect(), pad = 12;
    const by = a.right > b.right ? Math.min(a.right - b.right + pad, a.left - b.left) : a.left < b.left ? a.left - b.left - pad : 0;
    if (by) view.scrollTo({ left: view.scrollLeft + by, behavior: 'smooth' });
  };
  return { edges, reveal };
}
