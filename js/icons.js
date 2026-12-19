// Icons for the tools and shapes, on a 24 × 24 grid, drawn in the current text colour.

const svg = (body) => `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true">${body}</svg>`;
const dot = (x, y, r = 1.1) => `<circle class="f" cx="${x}" cy="${y}" r="${r}"/>`;

export const TOOL_ICONS = {
  // a round brush with a loaded tip
  paint: svg('<path d="M20.5 3.5 12.5 12" stroke-width="3.4"/><path class="f" d="M10.2 11.6c-2.6-.3-4.4 1.2-4.9 3.5-.4 2-1.2 3.4-2.8 4.4 3.8 1.4 9.6.8 10.4-3.9.3-2-.9-3.8-2.7-4z"/>'),
  // a spray pen and its mist
  airbrush: svg(`<path d="M21 21l-6-6" stroke-width="5"/><path d="M13.6 13.6 11.6 11.6" stroke-width="2.4"/>${dot(8.6, 8.6)}${dot(5.2, 9.6)}${dot(9.6, 5.2)}${dot(5.4, 5.4)}${dot(2.4, 7, 0.9)}${dot(7, 2.4, 0.9)}${dot(2.6, 2.6, 0.9)}`),
  // a stubby stick and a grainy line
  chalk: svg('<path d="M14.2 3.2l6.6 6.6-7 7-6.6-6.6z"/><path d="M11 6.4l6.6 6.6"/><path d="M2.5 20.5h15" stroke-width="2.6" stroke-dasharray=".1 3.6"/>'),
  pencil: svg('<path d="M3.5 20.5l1.3-5.2L16.3 3.8l3.9 3.9L8.7 19.2z"/><path d="M13.6 6.5l3.9 3.9"/><path class="f" d="M3.5 20.5l.7-2.8 2.1 2.1z"/>'),
  // a drop of thin colour, half full
  wash: svg('<path d="M12 2.8c3.8 4.6 6.4 7.8 6.4 11.4a6.4 6.4 0 0 1-12.8 0C5.6 10.6 8.2 7.4 12 2.8z"/><path class="f" d="M5.8 13.6c2-1.4 4.2-1.2 6.2 0s4.2 1.4 6.2 0a6.3 6.3 0 0 1-12.4 0z"/>'),
  // a fingertip dragging paint
  smudge: svg('<g transform="rotate(38 14 8)"><path d="M10.2 1v10.2a3.8 3.8 0 0 0 7.6 0V1"/><path d="M12.2 11.4a1.8 1.8 0 0 0 3.6 0V9.2h-3.6z" stroke-width="1.3"/></g><path d="M2.5 17.5c3-2.2 5 1.4 8.2-.4M4.5 21.3c3.6-2 6 1.2 10-.8 2-1 3.6-.8 5.5-.2"/>'),
  // a block eraser lifting paint off the line
  eraser: svg('<path d="M9.2 18.5 3.6 12.9a1.5 1.5 0 0 1 0-2.1l7.2-7.2a1.5 1.5 0 0 1 2.1 0l5.6 5.6a1.5 1.5 0 0 1 0 2.1l-7.2 7.2z"/><path class="f" d="M7.3 7.1l7.7 7.7-3.7 3.7H9.2L3.6 12.9a1.5 1.5 0 0 1 0-2.1z"/><path d="M15 20.5h6.5"/>'),
  // the saved picture coming back
  restore: svg('<path d="M3 4.5h18v15H3z"/><path d="M10.5 7.8 7.5 10.8l3 3M7.8 10.8h5.4a3 3 0 0 1 3 3v2"/>'),
};

// The badge: a Q whose tail is a paintbrush. The ring is cut by the brush's own outline,
// grown by an even gap, so the two stay apart at small sizes.
export const BADGE = `<button type="button" class="badge" data-act="about" aria-label="About Quantelish"><svg aria-hidden="true" viewBox="0 0 44 38"><g transform="translate(1.5 1)">
  <mask id="qcut"><path fill="#fff" d="M-2-2h48v42H-2z"/><path d="M19.5 16.5 26 23.7" stroke="#000" stroke-width="5.8" stroke-linecap="round"/><path d="M24.6 25.3 27.9 22.3c3.3.8 5.5 2.9 6.1 5.7.5 2.3 1.5 3.7 3.2 4.7-4.8 1.5-11.4-.8-12.6-7.4z" stroke="#000" stroke-width="3" stroke-linejoin="round"/></mask>
  <circle cx="20.5" cy="18" r="11.5" fill="none" stroke="currentColor" stroke-width="4.6" mask="url(#qcut)"/>
  <path d="M19.5 16.5 26 23.7" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round"/>
  <path fill="currentColor" d="M24.6 25.3 27.9 22.3c3.3.8 5.5 2.9 6.1 5.7.5 2.3 1.5 3.7 3.2 4.7-4.8 1.5-11.4-.8-12.6-7.4z"/>
</g></svg></button>`;

export const SHAPE_ICONS = {
  freehand: svg('<path d="M2.5 15.5C5 6 9 4.5 10 10.5s2.5 8.5 5.5 4 4-5.5 6-4.5"/>'),
  line: svg('<path d="M4 20 20 4"/>'),
  rect: svg('<path class="s" d="M3 5.5h18v13H3z"/>'),
  ellipse: svg('<ellipse class="s" cx="12" cy="12" rx="9.5" ry="7"/>'),
};
