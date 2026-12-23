# To do

- **Native app for iPad and Mac, with haptics.** A small shell around the web app that plays a bump when the zoom slider
  lands on 100%. Browsers can't do this.
  - Mac: `NSHapticFeedbackManager` (trackpad).
  - iPad: `UICanvasFeedbackGenerator`, through the Apple Pencil Pro or the Magic Keyboard for the M4 iPad Pro; the iPad
    has no haptic motor of its own. Test early: the Pencil reportedly only buzzes for touches the Pencil made.
  - Could also give files a more dependable home than browser storage.
- **Palette modes.** Flesh out the palette:
  - **Harmonies:** combinations that go together, worked out with colour science from the current colour.
  - **Colour blindness:** take the different types into account.
    To decide: preview the palette (and picture?) as each type sees it, warn when two colours look alike, or both.
  - **Stored palettes:** named sets of separate colours, kept to use again.
    To decide: whether each colour can have a name too.
- **More for layers:** locking a layer, dragging to reorder, rotating and flipping. Painting on a resized layer
  without fixing its size first.
- **Two tabs at once.** Drafts are kept per file, and there's only one for pictures that have never been saved. Two tabs
  working on the same one overwrite each other's draft.
- **Trim old revisions.** Every revision is a full picture. Show how much space files use, and allow thinning them out.
- **More for the graphics chip,** built on `js/gpu.js`. Measured on a third-generation iPad
  Air, fast pigment smudges, ms a frame on the processor and the chip: 60 px 16 / 10, 200 px 44 / 8, 400 px 92 / 16,
  800 px 225 / 58. Smooth is under 16, and 400 px feels smooth in use:
  - **Pigment strokes:** paint, airbrush, chalk, pencil and filled shapes in pigment mix. Already quick at normal sizes,
    so this mostly helps very large brushes.
  - **Blur and sharpen brushes.** New tools; the Paintbox had both, as "blur" and "crisp".
  - **Whole-picture effects:** blur, sharpen and colour adjustments, with a live preview and a slider. The Paintbox had an
    Effects menu, so these could be a tab of their own.
  - Not worth moving: plain strokes and the eraser, which the browser already draws quickly.
- **Try it with an Apple Pencil.** Pressure and one-finger panning after Pencil use are untested.
- **Choose a licence.** The repo is public but has none, so nobody may legally reuse the code. MIT is the usual simple
  choice if reuse is fine; leave it out if not.
