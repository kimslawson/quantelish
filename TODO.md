# To do

- **About screen.** Tapping the Q badge opens it. Contents to be decided; candidates are name and version, a credit
  to the Quantel Paintbox, and the gestures and keyboard shortcuts.
- **Native app for iPad and Mac, with haptics.** A small shell around the web app that plays a bump when the zoom slider
  lands on 100%. Browsers can't do this.
  - Mac: `NSHapticFeedbackManager` (trackpad).
  - iPad: `UICanvasFeedbackGenerator`, through the Apple Pencil Pro or the Magic Keyboard for the M4 iPad Pro; the iPad
    has no haptic motor of its own. Test early: the Pencil reportedly only buzzes for touches the Pencil made.
  - Could also give files a more dependable home than browser storage.
- **Keep unsaved work.** Changes since the last save are lost if the page reloads or the iPad drops the tab. Save a draft
  quietly in the background and offer it back.
- **Trim old revisions.** Every revision is a full picture. Show how much space files use, and allow thinning them out.
- **Measure on a real iPad.** All timings and memory figures so far are from headless Chrome on a Mac. Look first at
  pigment smudge with brushes over 200 px, which is already about one frame's worth of work there.
