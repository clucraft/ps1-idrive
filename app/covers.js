'use strict';
/**
 * covers.js - the pictures on the games' cards (tabs.js): a game's cover, as a pixel image the renderer keeps.
 *
 * A cover is a PNG named as its game, in <data>/covers/ (library.js finds it: game.cover). It gets there from
 * the page a phone sends games through, which looks a game's box art up by its name or takes a picture the
 * phone picks, and sends it at the size it is shown (the loader, loader/covers.js). Or it is a .png beside the
 * game on a USB stick (game.art), any size up to 1024 pixels: that one is made smaller here, once, and kept in
 * the covers folder like the others. A game without either has no cover, and its card a tile of its own (tabs.js).
 *
 * The renderer draws a pixel image at the nearest pixel, with no smoothing, so a cover is shown at exactly the
 * size it is kept at: SIDE screen pixels each way at most. What is handed over is that square whole: the cover
 * in its middle, on a dark ground of its own average colour (a box is seldom square).
 *
 * Only a few are held at a time (SLOTS, each a quarter megabyte here and in the renderer): those of the cards
 * on screen and the next ones along, the ones not asked for longest making room. One is read and unpacked at
 * a time, between frames; until it is there its card shows the tile.
 *
 *   const covers = new Covers({ dir, setImage, log, onChange, read });
 *   covers.frame()       a page is about to be drawn: what it asks for is read first, in the order it asks
 *   covers.id(game)      the image to draw (kit record.js: image(id, ...)), or 0 while there is none (yet)
 *   covers.reset()       the covers may be other files now (games were sent from a phone): all are read anew
 *   covers.rev           counts up with every cover that arrived
 *
 * Runs on the head unit's Node 8. (Its licence is the repository's it is in: the same file is in the NES, the SNES and the PS1 app.)
 */
const fs = require('fs');
const path = require('path');
const png = require('./png');

const SIDE = 256;                   // a card's picture: this many screen pixels each way
const SLOTS = 16;                   // covers held at once
const FIRST = 16;                   // their image ids: FIRST .. FIRST + SLOTS - 1 (the game's own picture is 1)
const MAX_FILE = 320 << 10;         // a cover in the covers folder, at most (the loader takes no bigger one)
const MAX_ART = 2 << 20, MAX_ART_SIDE = 1024;       // a picture beside a game, which a cover is made of
const GROUND = [18, 21, 26];        // under a picture that is see-through all over

/** pic ({ w, h, px: RGBA }) made smaller to fit a square of `side`, each new pixel the mean of those it covers; never bigger */
function fit(pic, side) {
    const k = Math.min(1, side / pic.w, side / pic.h);
    if (k >= 1) return pic;
    const w = Math.max(1, Math.round(pic.w * k)), h = Math.max(1, Math.round(pic.h * k)), out = Buffer.alloc(w * h * 4), src = pic.px;
    for (let y = 0; y < h; y++) {
        const y0 = Math.floor(y * pic.h / h), y1 = Math.max(y0 + 1, Math.floor((y + 1) * pic.h / h));
        for (let x = 0; x < w; x++) {
            const x0 = Math.floor(x * pic.w / w), x1 = Math.max(x0 + 1, Math.floor((x + 1) * pic.w / w));
            let r = 0, g = 0, b = 0, a = 0, n = 0;
            for (let yy = y0; yy < y1; yy++) {
                for (let i = (yy * pic.w + x0) * 4, end = (yy * pic.w + x1) * 4; i < end; i += 4) { const al = src[i + 3]; r += src[i] * al; g += src[i + 1] * al; b += src[i + 2] * al; a += al; n++; }
            }
            const o = (y * w + x) * 4;
            if (a) { out[o] = Math.round(r / a); out[o + 1] = Math.round(g / a); out[o + 2] = Math.round(b / a); }
            out[o + 3] = Math.round(a / n);
        }
    }
    return { w, h, px: out };
}

/** the square a card shows: pic in the middle of side x side opaque pixels, on its own average colour, darkened */
function well(pic, side) {
    const src = pic.px, out = Buffer.alloc(side * side * 4);
    let r = 0, g = 0, b = 0, a = 0;
    for (let i = 0; i < src.length; i += 4) { const al = src[i + 3]; r += src[i] * al; g += src[i + 1] * al; b += src[i + 2] * al; a += al; }
    const ground = a ? [Math.round(r / a * 0.34), Math.round(g / a * 0.34), Math.round(b / a * 0.34)] : GROUND;
    for (let i = 0; i < out.length; i += 4) { out[i] = ground[0]; out[i + 1] = ground[1]; out[i + 2] = ground[2]; out[i + 3] = 255; }
    const w = Math.min(pic.w, side), h = Math.min(pic.h, side), ox = (side - w) >> 1, oy = (side - h) >> 1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const i = (y * pic.w + x) * 4, o = ((y + oy) * side + x + ox) * 4, al = src[i + 3];
            if (al === 255) { out[o] = src[i]; out[o + 1] = src[i + 1]; out[o + 2] = src[i + 2]; }
            else if (al) for (let c = 0; c < 3; c++) out[o + c] = Math.round((src[i + c] * al + ground[c] * (255 - al)) / 255);
        }
    }
    return out;
}

/** a file's bytes, when it is no bigger than max: a Promise */
function read(file, max) {
    return new Promise((resolve, reject) => {
        fs.stat(file, (e, st) => {
            if (e) return reject(e);
            if (!st.isFile() || st.size > max) return reject(new Error('bigger than ' + (max >> 10) + ' KB'));
            fs.readFile(file, (e2, b) => (e2 ? reject(e2) : resolve(b)));
        });
    });
}

class Covers {
    /**
     * opts: { dir: the covers folder, setImage(id, w, h, px): the kit's, log, onChange(): a cover arrived,
     *         read(what, max, game) -> a Promise of the picture's bytes: for an app whose covers are no files of
     *         its own (the PS1 app asks its loader); what: the game's cover or art, as its library names it }
     */
    constructor(opts) {
        this.o = opts || {};
        this.log = this.o.log || console;
        this.slots = [];                // { id, key, ready, used }
        this.byKey = new Map();
        this.none = new Set();          // keys of pictures that could not be read: not tried again until reset()
        this.queue = [];
        this.busy = false;
        this.tick = 0;
        this.mark = 0;                  // the tick the page being drawn began at (frame)
        this.rev = 0;
    }

    frame() { this.mark = this.tick; }

    id(g) {
        const src = g && (g.cover || g.art);
        if (!src) return 0;
        const key = g.id + '|' + src;
        let s = this.byKey.get(key);
        if (s) { s.used = ++this.tick; return s.ready ? s.id : 0; }
        if (this.none.has(key)) return 0;
        if (this.slots.length < SLOTS) { s = { id: FIRST + this.slots.length, key: null, ready: false, used: 0 }; this.slots.push(s); }
        else {
            // the one not asked for longest makes room (never one that is being read)
            this.slots.forEach((q) => { if (q.ready && (!s || q.used < s.used)) s = q; });
            if (!s) return 0;
            this.byKey.delete(s.key);
        }
        s.key = key; s.ready = false; s.used = ++this.tick;
        this.byKey.set(key, s);
        this.queue.push({ slot: s, key, game: g });
        this._next();
        return 0;
    }

    reset() {
        this.byKey.clear(); this.none.clear(); this.queue.length = 0;
        this.slots.forEach((s) => { s.key = null; s.ready = true; s.used = 0; });      // (free to be taken; what they hold is drawn by nobody)
        this.rev++;
    }

    _next() {
        if (this.busy) return;
        // Of what the page as it is now asked for, the one it asked for first: the card the focus is on, then the
        // ones beside it. Else the one asked for last (the page has moved on; it may come back).
        this.queue = this.queue.filter((q) => q.slot.key === q.key);
        let at = -1;
        this.queue.forEach((q, n) => {
            if (at < 0) { at = n; return; }
            const u = q.slot.used, b = this.queue[at].slot.used, now = u > this.mark, best = b > this.mark;
            if (now ? !best || u < b : !best && u > b) at = n;
        });
        if (at < 0) return;
        const job = this.queue.splice(at, 1)[0];
        this.busy = true;
        this._load(job.game).then((px) => {
            if (job.slot.key !== job.key) return;
            this.o.setImage(job.slot.id, SIDE, SIDE, px);
            job.slot.ready = true;
            this.rev++;
            if (this.o.onChange) this.o.onChange();
        }).catch((e) => {
            this.log.warn('covers: ' + path.basename(job.game.cover || job.game.art) + ': ' + (e.message || e));
            this.none.add(job.key);
            if (job.slot.key === job.key) { this.byKey.delete(job.key); job.slot.key = null; job.slot.ready = true; job.slot.used = 0; }
        }).then(() => { this.busy = false; setImmediate(() => this._next()); });
    }

    /** a Promise of the SIDE x SIDE pixels for the game's card */
    _load(g) {
        const bytes = this.o.read || read;
        if (g.cover) return bytes(g.cover, MAX_FILE, g).then((b) => png.decode(b, { w: SIDE, h: SIDE, bytes: MAX_FILE })).then((pic) => well(pic, SIDE));
        return bytes(g.art, MAX_ART, g).then((b) => png.decode(b, { w: MAX_ART_SIDE, h: MAX_ART_SIDE, bytes: MAX_ART })).then((pic) => {
            const small = fit(pic, SIDE);
            this._keep(g, small);
            return well(small, SIDE);
        });
    }

    /** the picture beside a game, made small, is kept as that game's cover: next time it is read as one */
    _keep(g, pic) {
        if (!this.o.dir || this.o.read) return;          // (no covers folder of its own: made small each time it is first shown)
        const file = path.join(this.o.dir, path.basename(g.art));
        try {
            try { fs.mkdirSync(this.o.dir); } catch (e) { if (e.code !== 'EEXIST') throw e; }
            fs.writeFileSync(file + '.tmp', png.encode(pic.w, pic.h, pic.px));
            fs.renameSync(file + '.tmp', file);
        } catch (e) { this.log.warn('covers: keeping ' + path.basename(file) + ': ' + e.message); }
    }
}

module.exports = { Covers, fit, well, SIDE, SLOTS, FIRST, MAX_FILE, MAX_ART, MAX_ART_SIDE };
