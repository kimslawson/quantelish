# Quantelish

A touch-first paint app in the spirit of the Quantel Paintbox: hierarchical menu panels,
colour-coded command blocks, and a palette with a real mixing area. It's plain HTML/CSS/JS
with no build step.

A personal project and a tribute. It isn't affiliated with or endorsed by Quantel or its successors.

Run locally: `python3 -m http.server 8765`, then open http://localhost:8765
(on an iPad, use your Mac's LAN address and run the server with `--bind 0.0.0.0`).

## Conventions borrowed from the Paintbox
- **Red** block = active choice · **green** = value (drag sideways to scrub, tap ‹ › to step) · **blue** = special / opens something
- With the palette up, touching the picture picks its colour
- Palette: tap a swatch to take it, hold to store; paint in the mix area, tap it to pick. The mixing brush is the picture's brush, eraser included (tint and restore paint instead)
- Files are a straight list of revisions: `save` appends one, whichever revision you changed. Drag `Rev x of y` to scrub through them on the artboard; a scrub is one undo step, so unsaved changes can be got back
- `layers` (Picture tab) shows the picture's layers in place of its details: tap one to paint on it, the eye to hide or
  show it; name it, set its opacity and blend mode (multiply, screen, overlay and the rest; tap the left of the button to
  go back), and add, copy, delete, move up or down, or merge it into the one below. `import` adds an image as a new layer,
  shown as big as fits.
- `resize` puts handles on the chosen layer: drag inside it to move it, a corner to resize it keeping its shape, a side to
  stretch it. Its position and size show beside it, and in a panel where they can be typed,
  sums and all: `800/2`, `(120+40)*1.5`, `300px - 12`, or `*2` to double what's there. Resizing loses nothing: a layer
  keeps its pixels at their own size however often it's resized. The first stroke painted on a resized layer fixes it at
  that size (undoing the stroke undoes that too) Every change
  to the layers can be undone. Brushes, smudge and pigment work on the chosen layer; picking a colour from the picture
  takes it as seen. A hidden layer can't be painted on. How many layers there can be depends on the picture's size: 7 at
  an iPad's screen size, 2 for a 12-megapixel photo
- Rename a picture by editing its name in the Picture tab. `open` lists files to open; `pictures` lists them to rename, duplicate (with their history) or delete
- Unsaved changes are kept as a draft in the browser and come back after a reload or a dropped tab. Undo and redo come back
  too, for the last picture you changed (its newest 80 MB of steps), and so does the colour stack
- `import` starts a new picture from an image on the device, at the image's own size (scaled down past about 12 megapixels),
  and keeps the untouched image as revision 1; `export` saves a PNG to it
- Zoom: drag the green slider or tap − and +; double-click the percentage to fit the screen
- The eraser goes back to bare paper; the restore brush paints back the revision you're working from
- Colour stack: every colour you settle on is kept; prev / next step back and forth through all of them
- Colour tab: `system` cycles the left-hand sliders through HSB, HWB, CMYK and OKLCH; RGB is always on the right
- `mode` steps through five ways to pick: plain sliders; `coloured` sliders (press the colour you want); `space`, a 2D area
  with a slider for hue; `image`, to pick colours from a picture of your own (`pick image` chooses it; pinch to zoom in); and
  `random`, an endless sheet of colours to drag along and pick from, where neighbours go together (after 0to255.com's colour grid)
- In `space`, `viz` changes how RGB and CMYK are shown: a `chart` of every combination, where a drag stays in its tile for
  fine-tuning; the colour cube `peeled` from its white corner, layer by layer, down to black (in CMYK that's K); or a `cut`
  square across it, from black to white. More can be added in `js/cube.js`
- `usage` limits every colour selector to the colours in the picture you're painting; the rest are greyed. Moving one slider
  may nudge the others, since you always land on a colour that's really there
- Mixing, on the picture and in the palette alike: `digital mix` covers and blends as light; `pigment mix` mixes like paint (blue + yellow → green). In pigment mode a stroke covers bare paper, and moves paint already there about halfway to the brush colour
- Each tab shows what it has selected: the tool, the shape (solid when filled) and the colour

## Gestures & keys
Two fingers pinch/pan the picture. When the menu or the mixing area is wider than the window, pan it sideways with two fingers, a trackpad or the mouse wheel. After an Apple Pencil is used, one finger pans and only the Pencil paints.
Keys: `1`–`8` tools · `[` `]` size · `P`/`Tab` palette · `X` / `⇧X` previous / next colour · `0` fit · `+` `-` zoom · `Space`-drag pan · `⌘Z` / `⇧⌘Z` · `⌘S` save.

## Layout
- `js/brush.js` — dab brush engine and `Surface` (picture + stroke layer + undo)
- `js/palette.js` — swatches, mixing area, sizes, current colour
- `js/main.js` — menu panel, view, input
- `js/colour.js` — colour maths (HSB, HWB, CMYK, OKLCH)
- `js/picker.js` — the coloured sliders and 2D colour areas
- `js/cube.js` — the colour cube, peeled and cut
- `js/calc.js` — sums typed into number fields
- `js/drift.js` — the endless sheet of random colours
- `js/used.js` — finding the colours a picture uses
- `js/pigment.js` — the pigment-mixing model
- `js/pan.js` — sideways panning for the menu and the mixing area
- `js/gpu.js` — a small layer for running effects on the graphics chip (WebGL 2), and smudge built on it. Where there's
  no usable chip, smudge falls back to the processor
- `js/files.js` — files and revisions, stored in the browser (IndexedDB)
- `js/encoder.js` — background PNG encoding for saves and exports
- `icons/` — the app icon: `favicon.svg` is the simple drawing for small sizes, `icon.svg` the detailed one for 128 px and up
- `js/icons.js` — tool and shape icons

## Tests
`npm test` runs the smoke tests in headless Chrome, in about ten seconds. They need Node 22+ and Chrome, and there's
nothing to install. `npm test -- zoom files` runs only the tests with those words in their names. Run them before each
commit, and add one for each new feature.

`tests/bench.html` times smudge on the device it's opened on, processor against graphics chip, and measures touches.

## Memory and storage
- Undo keeps only the 64 px squares each change touched, and squares of a single colour cost almost nothing. It holds up
  to 160 MB (`budget` in `js/brush.js`), then drops the oldest steps. It isn't saved with the file.
- A revision is one flattened PNG: about 0.5 MB for a sketch, up to 10 MB for a full-page photo at 2732 × 1690.
