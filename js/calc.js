// Arithmetic typed into a number field, as in Affinity's apps: 800/2, (120+40)*1.5, 300px - 12.
// Numbers may say px, the only unit there is. Starting with +, *, × , / or ÷ works on the
// value already there: *2 doubles it. (A leading - is a negative number: places can be.)
// No eval: a small parser, so nothing typed can run as code. Returns null if it can't be worked out.
export function calc(text, now) {
  let s = String(text).toLowerCase().replace(/px/g, ' ').replace(/[×x]/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/,/g, '.').trim();
  if (!s) return null;
  if (/^[+*/]/.test(s) && Number.isFinite(now)) s = `(${now})${s}`;
  let i = 0;
  const space = () => { while (s[i] === ' ') i++; };
  const peek = () => (space(), s[i]);
  function sum() {
    let v = product();
    for (let c; (c = peek()) === '+' || c === '-';) { i++; const r = product(); v = c === '+' ? v + r : v - r; }
    return v;
  }
  function product() {
    let v = unary();
    for (let c; (c = peek()) === '*' || c === '/';) { i++; const r = unary(); v = c === '*' ? v * r : v / r; }
    return v;
  }
  function unary() {
    const c = peek();
    if (c === '-' || c === '+') { i++; const v = unary(); return c === '-' ? -v : v; }
    if (c === '(') { i++; const v = sum(); if (peek() !== ')') throw Error('a bracket is missing'); i++; return v; }
    const m = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/.exec(s.slice(i));
    if (!m) throw Error('not a number');
    i += m[0].length;
    return parseFloat(m[0]);
  }
  try {
    const v = sum();
    return peek() === undefined && Number.isFinite(v) ? v : null;
  } catch { return null; }
}
