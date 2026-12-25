# Spirograph

A web version of the classic drawing toy. Roll a toothed gear around a frame with a pen in one of its holes, layer curves, then colour in the cells between the lines. Works offline and installs to an Android home screen.

## Publishing on GitHub Pages

There is no build step. In the repository choose **Settings → Pages → Deploy from a branch**, pick the branch and the `/ (root)` folder. The app appears at `https://<user>.github.io/<repository>/`.

On Android, open that address in Chrome and tap **Install app** in the header (or *Add to Home screen* in the browser menu).

When adding a file, list it in `sw.js` too, so that it is available offline.

## How it works

| File | Contents |
| --- | --- |
| `js/shapes.js` | Gear and frame shapes, which pieces fit, period and symmetry of a curve |
| `js/mechanics.js` | Rolling, separating and re-meshing under a pull on the pen |
| `js/cells.js` | Splitting a drawing into cells, finding rotated copies |
| `js/drawing.js` | The operation list a drawing consists of, and the colour bitmap |
| `js/app.js`, `js/store.js` | Interface and `localStorage` |

**Units.** Lengths are measured in teeth. Shapes are defined by their radius of curvature, `rho(phi) = rho0 (1 + eps cos(k phi))`, so a gear with *n* teeth has a perimeter of exactly *n*, and curves close exactly after lcm(frame teeth, gear teeth).

**Size.** Pieces only mesh if their teeth are equally large, so gear size = frame size × gear teeth / frame teeth. The frame's size and tooth count are free and set the tooth size; the gear's size slider steps through the tooth counts that fit. Size 100 is a 96-tooth frame with standard teeth. Mechanics run in units of teeth and are scaled when drawn.

**Rolling.** A meshed gear has one degree of freedom, the contact position *s*. It moves downhill on the distance between pen and pointer (overdamped motion), so dragging back retraces the curve.

**Separating.** Contact can push but not pull. If the force would move the gear's contact point away from the frame by more than the *Grip* setting allows, the gear comes loose, the pen lifts, and the gear follows the pointer freely until it touches the frame again. Grip 0 is strictly physical and hard to use.

**Which gears fit inside.** A convex gear keeps a single contact point inside a convex frame if it is everywhere more sharply curved than the frame (Blaschke's rolling theorem). Only tooth counts that pass are offered for the chosen frame. Any gear works outside; there the list stops at the frame's own tooth count. The ×n under a count is the rotational symmetry of the resulting curve.

**Drawings** are stored as a list of operations (rolled intervals, brush paths, fills), not as images, and are replayed when opened.

## Development

```
npm start   # serves on http://localhost:8000
npm test
```
