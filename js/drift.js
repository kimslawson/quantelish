// The Colour tab's random colours: a sheet that goes on for ever to the left and right.
//
// It isn't really random. After 0to255.com's colour grid: only one cell is, and
// the rest spread out from it, each the average of its neighbours after every one of those has
// been nudged. So neighbours belong together and the sheet wanders all over the colours there are.
// 0to255's grows downwards; this grows sideways, both ways, as it's looked at.
//
// Cells are done like a chessboard: the black squares come from each other, then each white
// square from the black ones around it.

const NUDGE = 192; // the most a colour moves between one cell and the next, over all three channels

const within = (v) => Math.min(255, Math.max(0, v));

export class Drift {
  constructor(rows, random = Math.random) {
    this.rows = rows; this.random = random;
    this.black = new Map(); this.white = new Map(); // column → its colours, by row
    this.lo = this.hi = 0; // the columns whose black squares are done
    this.grow(0); // everything spreads from here, whichever way is looked at first
  }
  // Red, green and blue share one allowance and draw on it in any order: a big move in the
  // first leaves little for the others, so a colour shifts in hue more than it goes grey.
  nudged([...c], most) {
    const left = [0, 1, 2];
    while (left.length) {
      const [k] = left.splice(Math.floor(this.random() * left.length), 1), v = Math.round(within(c[k] + (this.random() * 2 - 1) * most));
      most -= Math.abs(v - c[k]); c[k] = v;
    }
    return c;
  }
  blend(from) { // [colour, distance] pairs; those off the sheet are missing
    const near = from.filter(([c]) => c).map(([c, d]) => this.nudged(c, NUDGE * d));
    return [0, 1, 2].map((k) => Math.round(near.reduce((s, c) => s + c[k], 0) / near.length));
  }
  grow(col, back) { // back: which way the columns already done are
    const out = [], a = this.black.get(col + back), b = this.black.get(col + back * 2), diagonal = Math.SQRT2;
    for (let r = Math.abs(col % 2); r < this.rows; r += 2) {
      if (!a) out[r] = r ? this.blend([[out[r - 2], 2]]) : [0, 1, 2].map(() => Math.floor(this.random() * 256));
      else out[r] = this.blend([[a[r - 1], diagonal], [a[r + 1], diagonal], ...(r === 0 || r === this.rows - 1 ? [[b?.[r], 2]] : [])]);
    }
    this.black.set(col, out);
  }
  at(col, row) {
    while (this.hi < col + 1) this.grow(++this.hi, -1);
    while (this.lo > col - 1) this.grow(--this.lo, 1);
    if ((col + row) % 2 === 0) return this.black.get(col)[row];
    if (!this.white.has(col)) this.white.set(col, []);
    const here = this.black.get(col);
    return (this.white.get(col)[row] ||= this.blend([[here[row - 1], 1], [here[row + 1], 1], [this.black.get(col - 1)[row], 1], [this.black.get(col + 1)[row], 1]]));
  }
}
