# Sidebar Smack

An Obsidian plugin that opens and closes the sidebars when you push the cursor into the edge of the screen, macOS-style. It also makes readable line length glide and use the space that closed sidebars free up.

Built for the iPad with a trackpad. Works on desktop too.

## What it does

Smack the cursor into the **left** edge for the left sidebar, or the **right** edge for the right one. How hard you hit decides what happens:

| | Sidebar closed | Sidebar open |
|---|---|---|
| **Light** | Nothing | Nothing |
| **Medium** | Peeks part-way out. Keep the pointer on it, click it, or smack again and it opens. Move away and it slides back. | Flinches toward shut and springs back. Smack again quickly and it closes. |
| **Hard** | Opens | Closes |

It only responds to a cursor (trackpad or mouse). Finger swipes on the iPad are left to Obsidian.

### Two ways of measuring "hard"

- **Smack speed** (default; the only option on iPad): how fast the cursor is moving when it hits the edge.
- **Push** (Windows desktop only): how hard you *keep pushing* once the cursor is pinned against the edge. Windows stops moving the cursor there, but the mouse still reports your hand's movement, and a small hidden PowerShell helper reads it. In this mode a medium push makes the sidebar follow your push part-way and slide back when you ease off. Switch it on in settings under **Hardness**.

## Readable line length

Two extras for Obsidian's **Readable line length** setting (Settings → Editor):

**Animate line length.** Toggling readable line length, or opening and closing a sidebar, glides the text column into place over about 250 ms instead of snapping.

**Grow into closed sidebars.** Normally the text column re-centres every time a sidebar opens or closes, so it jumps around. With this on:

- **Both sidebars open:** the column sits where Obsidian normally puts it. This is the home position.
- **Left sidebar closed:** the left edge moves out into the freed space and the right edge stays put.
- **Right sidebar closed:** the right edge moves out and the left edge stays put.
- **Both closed:** both edges move out.

How far an edge moves is worked out from the live layout. It goes to where that edge would sit if Obsidian centred the column with only that sidebar closed. It keeps working if you resize a sidebar or the window. **Which edge moves** is set separately for PC and iPad. "Opposite side" flips it, so closing the left sidebar moves the right edge out. Defaults: Opposite on PC, Closed side on iPad.

This only applies to a note that fills the main area. Side-by-side panes keep normal centring. On iPad with unpinned (floating) sidebars, the sidebars slide over the note without taking space, so the text stays in its widest layout.

## Install (BRAT)

This isn't in Obsidian's community plugin list, so it installs through [BRAT](https://github.com/TfTHacker/obsidian42-brat).

1. In Obsidian, install and enable **BRAT** from Community plugins.
2. Open the command palette and run **BRAT: Add a beta plugin for testing**.
3. Paste `https://github.com/IPCMF/obsidian-sidebar-smack` and add it.
4. Enable **Sidebar Smack** in Settings → Community plugins.

BRAT checks for updates on startup.

## Settings

Open **Settings → Sidebar Smack**.

**Calibrate panel:** while the settings tab is open, smacks are measured but don't open anything. Hit each edge softly, medium and hard, read the numbers off the list, then set the limits between them.

| Setting | Default | What it does |
|---|---|---|
| Left edge / Right edge | On | Which edges respond |
| On desktop / On iPad | On | Which devices respond |
| Hardness | Smack speed | Smack speed, or push (Windows only) |
| Light limit | 1,200 px/s | At or below this, nothing happens |
| Hard threshold | 4,250 px/s | At or above this, opens or closes straight away |
| Peek size | 45% | How much of the sidebar a medium smack shows |
| Hold to open | 450 ms | Keep the pointer on a peek this long to open it (0 = never) |
| Follow-up window | 900 ms | Time for a second smack to close an open sidebar |
| Edge tolerance | 0 px | How close to the edge counts as hitting it |
| Show readings | Off | Pop up the speed every time you hit an edge |
| Animate line length | On | Glide instead of snap |
| Animation length | 250 ms | How long the glide takes |
| Grow into closed sidebars | On | See above |
| Which edge moves — PC | Opposite side | Or "Closed side" |
| Which edge moves — iPad | Closed side | Or "Opposite side" |

Push mode has its own settings: light limit, open/close pressure, spring-back speed and furthest peek. Pressure is measured in raw mouse counts, so it depends on your mouse's DPI. Calibrate it.

There's also a command, **Toggle edge smacking on/off**.

## Limitations

- The half-way peek is a stand-in panel in the sidebar's colour. When it commits, the real sidebar takes over.
- Pinned sidebars on iPad aren't detected (Obsidian doesn't expose that), so a hard smack closes those too.
- If there's another monitor on that side, the cursor passes through instead of stopping at the edge, so there's nothing to smack.
- Push mode needs Windows PowerShell. If the helper can't start, the plugin says so and falls back to smack speed.

## Releasing an update

1. Change the code and run `npm run build`.
2. Bump `version` in `manifest.json` and add the same version to `versions.json`.
3. Commit and push to `main`.

The **Release** GitHub Action builds the plugin and publishes a release named after the new version, with `main.js`, `manifest.json` and `styles.css` attached. BRAT picks it up from there. You can also run the action by hand from the **Actions** tab.

## Development

```
npm install
npm run dev     # rebuild main.js on save
npm test        # gesture maths tests
npm run build   # typecheck + production build
```

| File | What's in it |
|---|---|
| `src/main.ts` | Plugin, gesture handling, settings tab |
| `src/gesture.ts` | Speed tracking and push pressure maths (no Obsidian imports, so it's testable) |
| `src/rawinput.ts` | Windows raw-mouse helper for push mode |
| `src/linewidth.ts` | Sidebar-aware, animated readable line length |
| `styles.css` | Peek panel, tug animation, settings styling |
