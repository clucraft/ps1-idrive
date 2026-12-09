'use strict';
/**
 * The app's icon, app/icon.png: 140 x 140, white on nothing, as the head unit's menu and the MGU Store show it.
 * Drawn here, so that it is in the repository as what it is made of and not only as a picture:
 *
 *   node tools/icon.js        (then npm run build:store, which copies it to store/icon.png)
 *
 * A rounded frame, the letters "PS1" as thick strokes, and the red line the NES and SNES apps' icons have.
 */
const fs = require('fs');
const path = require('path');
const { encode } = require('./png');

const SIZE = 140, SUB = 4;          // pixels, and samples each way within one
const WHITE = [255, 255, 255], RED = [200, 16, 46];

/** the points of an arc: centre, radius, from angle to angle in degrees (0 right, 90 up) */
function arc(cx, cy, r, a0, a1) {
    const pts = [], n = Math.max(8, Math.ceil(Math.abs(a1 - a0) / 6));
    for (let i = 0; i <= n; i++) { const a = (a0 + (a1 - a0) * i / n) * Math.PI / 180; pts.push([cx + r * Math.cos(a), cy - r * Math.sin(a)]); }
    return pts;
}
// each letter in a box one high: its strokes as lines of points, and how wide it is
const LETTERS = {
    P: { w: 0.54, strokes: [[[0, 1], [0, 0], [0.28, 0]].concat(arc(0.28, 0.26, 0.26, 90, -90), [[0, 0.52]])] },
    S: { w: 0.56, strokes: [arc(0.28, 0.255, 0.255, 25, 270).concat(arc(0.28, 0.755, 0.245, 90, -155))] },
    1: { w: 0.34, strokes: [[[0.02, 0.24], [0.26, 0], [0.26, 1]]] },
};
const GAP = 0.2;

function distToSegment(px, py, a, b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy;
    const t = l2 ? Math.max(0, Math.min(1, ((px - a[0]) * dx + (py - a[1]) * dy) / l2)) : 0;
    return Math.hypot(px - a[0] - t * dx, py - a[1] - t * dy);
}

function draw() {
    // the letters, placed: cap height H from the line `top` down, in the middle across
    const H = 40, top = 44, stroke = 8.4, text = 'PS1';
    const total = text.split('').reduce((w, c) => w + LETTERS[c].w, 0) + GAP * (text.length - 1);
    const lines = [];
    let x = (SIZE - total * H) / 2;
    text.split('').forEach((c) => {
        LETTERS[c].strokes.forEach((s) => { for (let i = 0; i + 1 < s.length; i++) lines.push([[x + s[i][0] * H, top + s[i][1] * H], [x + s[i + 1][0] * H, top + s[i + 1][1] * H]]); });
        x += (LETTERS[c].w + GAP) * H;
    });
    // the frame: a rounded square, as a line
    const fx = 70, fy = 70, hw = 51, hh = 56, r = 22, fw = 7;
    const frame = (px, py) => { const qx = Math.abs(px - fx) - (hw - r), qy = Math.abs(py - fy) - (hh - r); return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - r; };
    const line = { x0: 40, x1: 100, y0: 101, y1: 107 };

    const out = Buffer.alloc(SIZE * SIZE * 4);
    for (let y = 0; y < SIZE; y++) for (let xx = 0; xx < SIZE; xx++) {
        let white = 0, red = 0;
        for (let sy = 0; sy < SUB; sy++) for (let sx = 0; sx < SUB; sx++) {
            const px = xx + (sx + 0.5) / SUB, py = y + (sy + 0.5) / SUB;
            if (px >= line.x0 && px < line.x1 && py >= line.y0 && py < line.y1) { red++; continue; }
            if (Math.abs(frame(px, py) + fw / 2) <= fw / 2) { white++; continue; }
            // (only the letters near this pixel are measured)
            if (py > top - stroke && py < top + H + stroke && lines.some((l) => distToSegment(px, py, l[0], l[1]) <= stroke / 2)) white++;
        }
        const n = white + red, i = (y * SIZE + xx) * 4;
        if (!n) continue;
        for (let k = 0; k < 3; k++) out[i + k] = Math.round((WHITE[k] * white + RED[k] * red) / n);
        out[i + 3] = Math.round(255 * n / (SUB * SUB));
    }
    return encode(SIZE, SIZE, out);
}

if (require.main === module) {
    const file = path.resolve(__dirname, '..', 'app', 'icon.png');
    fs.writeFileSync(file, draw());
    console.log('icon: wrote app/icon.png (' + fs.statSync(file).size + ' bytes)');
}
module.exports = { draw };
