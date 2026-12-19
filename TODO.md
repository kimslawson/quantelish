# To do

- **Native app for iPad and Mac, with haptics.** A small shell around the web app that plays a bump when the zoom slider
  lands on 100%. Browsers can't do this.
  - Mac: `NSHapticFeedbackManager` (trackpad).
  - iPad: `UICanvasFeedbackGenerator`, through the Apple Pencil Pro or the Magic Keyboard for the M4 iPad Pro; the iPad
    has no haptic motor of its own. Test early: the Pencil reportedly only buzzes for touches the Pencil made.
  - Could also give files a more dependable home than browser storage.
- **Two tabs at once.** Drafts are kept per file, and there's only one for pictures that have never been saved. Two tabs
  working on the same one overwrite each other's draft.
- **Trim old revisions.** Every revision is a full picture. Show how much space files use, and allow thinning them out.
- **Palm rejection.** Middling on a real iPad without a Pencil. Idea: ignore touches with a large contact area, and drop
  a stroke if its touch spreads. Needs readings of finger and palm sizes from the iPad first.
- **Smudge speed on the iPad.** Three to four times faster than it was, but a 400 px pigment smudge still takes about a
  frame on a Mac. If it lags on the iPad, move it to the graphics chip (WebGL).
- **Try it with an Apple Pencil.** Pressure and one-finger panning after Pencil use are untested.
- **Choose a licence.** The repo is public but has none, so nobody may legally reuse the code. MIT is the usual simple
  choice if reuse is fine; leave it out if not.
