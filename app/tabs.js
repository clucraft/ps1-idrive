'use strict';
/**
 * tabs.js - the game's screen while no game is on it: three pages under a row of tabs.
 *
 *   Games       a shelf of cards, one a game, each with its cover (or a tile of its own while it has none): the
 *               one played last first, then every game by title. The card the focus is on is the wide one at
 *               the left, with what is kept of the game and its buttons: "Continue" or "Play", "Start over",
 *               and whatever else the app has for it (opts.actions). The cards after it follow to the right.
 *   Add games   the code to scan for the page a phone sends games through (main.js draws it: opts.drawAdd)
 *   Settings    every setting of app.json, by its "group", in two columns: a switch, or one value of several
 *
 * It is drawn (the head unit's own lists have no tabs, a fixed number of rows, no pictures, and nothing a
 * gamepad can steer), on the game's screen (the GPU renderer shows one drawn screen of an app). The same file
 * is in the NES, the SNES and the PS1 app: what differs between them comes in through opts. Nothing here knows
 * the head unit: main.js hands over what was done with whatever is at hand, as one of
 *
 *   { turn: n }       the iDrive controller turned n clicks (+ clockwise): along the tabs, the cards, the settings
 *   { push: 'E' }     pushed right, 'W' left: the next card and the one before; another tab; a setting's other value
 *   { push: 'S' }     pushed down, 'N' up: through the buttons of the card (up from its first: to the tabs);
 *                     a setting down or up (up from the first: to the tabs)
 *   { press: true }   pressed: the card's button the focus is on (at first: play); the setting's next value;
 *                     into the page from the tabs
 *   { step: 1 }       the next card or setting (-1: the one before), into the page from the tabs: a touch button
 *   { tab: 1 }        the tab to the right (-1: to the left), from wherever the focus is; past the last, the first
 *
 * A USB gamepad's D-pad is the pushes, its A the press, LB and RB the tabs; the four buttons under the page on
 * the touchscreen are the next tab, a step back, a step on and the press (main.js, controls.js).
 *
 *   const tabs = new Tabs({ name: 'SNES', accent: '#6a5ae0', games: () => [...], current: () => game, settings,
 *       about(game, last) -> { tag, lines: [..], note }, actions(game, last) -> [{ id, label, icon, stay }],
 *       onAct(game, id), cover(game) -> an image's id or 0, frame(), empty: [..], words: { ok, tabs, noPad }, addHints: [..],
 *       drawAdd(r, x, y, k, w, h), onTab(name) });
 *   tabs.open('games');  tabs.input({ turn: 1 });
 *   tabs.draw(recorder, x, y, k, width, height, { notice, bad, status, pad });
 *   tabs.drawBar(recorder, buttons, hint);
 *   tabs.rev             counts up with everything that changes what draw() shows
 *
 * actions: icon 'disc' draws a disc before the label ('play' is the first button's); stay: the focus stays on
 * the button when it is pressed (the next press is the disc after). empty: the lines under "No games yet", or a
 * function that gives them, or { title, lines } when the app knows why there are none. words: what a gamepad's
 * buttons are called and what is said without one, or a function that gives that (a pad of another make plugged in).
 *
 * Sizes are screen pixels on iDrive 7 (k = 1): a cover is ART pixels each way there, and the renderer shows a
 * pixel image without smoothing, so it is drawn at exactly that.
 */
const TABS = [['games', 'Games'], ['add', 'Add games'], ['settings', 'Settings']];
const PAD = 40;                     // left and right of the page
const HEAD = 76;                    // the strip of the tabs
const ART = 256;                    // a cover (covers.js: SIDE)
const CARD_W = ART + 24, CARD_H = 384, HERO_W = 520, GAP = 20, RAIL = 40;
const ROW = 46, ROW_GAP = 3, GROUP = 26, GROUP_GAP = 7, COLS_GAP = 32;
const C = { text: '#e8eaed', soft: '#aab1ba', dim: '#8c939c', key: '#ffffff', btn: '#1a1e24', row: '#12151a', edge: '#4a525c', rule: '#23282f',
    bad: '#ff8f8f', good: '#7ddc8a', off: '#0b0d10', faint: '#3a4048' };
// a game without a cover: a ground and a light of one colour, picked by its name
const TILES = [['#3a2a6a', '#8a78e8'], ['#16424a', '#3bc6c0'], ['#4a2a16', '#f09a4a'], ['#4a1a2a', '#f06a8a'],
    ['#1f3a1a', '#7dcc5a'], ['#1a2f52', '#5a9af0'], ['#46401a', '#e8d04a'], ['#3a1a46', '#c86ae8']];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const hex = (c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
const mix = (a, b, t) => '#' + hex(a).map((v, i) => ('0' + Math.round(v + (hex(b)[i] - v) * t).toString(16)).slice(-2)).join('');
/** a number of a name (FNV-1a) */
function hash(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; }
/** "Sound (needs the loader)" -> ["Sound", "needs the loader"]: a label or a value, and what it says of itself in brackets */
function parts(label) { const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(String(label)); return m && m[1] ? [m[1], m[2]] : [String(label), '']; }
const upper = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);
/** the letter a title is filed under */
const letter = (title) => { const c = String(title || '').trim().charAt(0).toUpperCase(); return c >= 'A' && c <= 'Z' ? c : '#'; };

class Tabs {
    constructor(opts) {
        this.o = opts || {};
        this.accent = this.o.accent || '#c8102e';
        this.light = mix(this.accent, '#ffffff', 0.5);     // the app's colour as letters on black
        this.tab = 0;
        this.zone = 'page';                         // where the focus is: 'tabs', or 'page' (a card, a setting)
        this.at = { games: 0, settings: 0 };        // the card or the setting the focus is on
        this.act = 0;                               // Games: the card's button the focus is on (0: play)
        this.pad = null;                            // the gamepad's name, as draw() was last told
        this.rev = 0;
    }

    get name() { return TABS[this.tab][0]; }

    /** the rows of the page the tab shows: the games' cards, or the settings */
    rows() {
        if (this.name === 'games') {
            const cur = this.o.current ? this.o.current() : null;
            const rows = (this.o.games ? this.o.games() : []).map((g) => ({ game: g }));
            if (cur) rows.unshift({ game: cur, last: true });
            return rows;
        }
        if (this.name === 'settings') {
            // by their groups, in the order those first come: the order they are drawn in, and gone through
            const s = this.o.settings, shown = s ? s.schema.filter((it) => (s.shown ? s.shown(it) : !it.hidden)) : [], groups = [];
            shown.forEach((it) => { const name = it.group || 'More'; if (groups.indexOf(name) < 0) groups.push(name); });
            return groups.reduce((all, name) => all.concat(shown.filter((it) => (it.group || 'More') === name).map((it) => ({ item: it }))), []);
        }
        return [];
    }

    /** a card's buttons: the first is what a press does */
    actions(row) {
        const list = this.o.actions ? this.o.actions(row.game, !!row.last) : null;
        return list && list.length ? list : [{ id: 'play', label: row.last ? 'Continue' : 'Play' }, { id: 'fresh', label: 'Start over' }];
    }

    /** shows the page `name`, the focus on its rows (on the tabs, for a page without rows) */
    open(name) {
        const i = TABS.findIndex((t) => t[0] === name);
        if (i < 0) return;
        this.tab = i;
        this.act = 0;
        if (name === 'games') this.at.games = 0;                       // (the game to carry on with)
        this.zone = this.rows().length ? 'page' : 'tabs';
        this.rev++;
    }

    _tab(i) {
        if (i === this.tab) return;
        this.tab = i;
        this.act = 0;
        if (this.zone === 'page' && !this.rows().length) this.zone = 'tabs';
        if (this.o.onTab) this.o.onTab(this.name);
    }

    /** a setting's value d further along its list (a switch: on to the right, off to the left, the other on a press) */
    _step(item, d, pressed) {
        const s = this.o.settings;
        if (item.type === 'bool') return s.set(item.key, pressed ? !s.get(item.key) : d > 0);
        const list = item.type === 'choice' ? (item.options || []).map((o) => o[0]) : item.steps || [];
        if (!list.length) return null;
        const i = list.indexOf(s.get(item.key));
        // (a press goes round; a push stops at the ends)
        const to = pressed ? ((i < 0 ? 0 : i + 1) % list.length) : clamp((i < 0 ? 0 : i) + d, 0, list.length - 1);
        return to === i ? null : s.set(item.key, list[to]);
    }

    input(ev) {
        if (!ev) return;
        const n = TABS.length, name = this.name;
        if (ev.tab) this._tab((((this.tab + ev.tab) % n) + n) % n);
        else if (this.zone === 'tabs') {
            if (ev.turn) this._tab(clamp(this.tab + ev.turn, 0, n - 1));
            else if (ev.push === 'E') this._tab(clamp(this.tab + 1, 0, n - 1));
            else if (ev.push === 'W') this._tab(clamp(this.tab - 1, 0, n - 1));
            else if ((ev.push === 'S' || ev.press || ev.step) && this.rows().length) this.zone = 'page';
        } else {
            const rows = this.rows(), last = rows.length - 1;
            if (last < 0) this.zone = 'tabs';
            else {
                const at = clamp(this.at[name], 0, last), row = rows[at], d = ev.turn || ev.step || 0;
                if (d) { this.at[name] = clamp(at + d, 0, last); this.act = 0; }
                else if (row.game) {
                    const acts = this.actions(row), act = clamp(this.act, 0, acts.length - 1);
                    if (ev.push === 'E' || ev.push === 'W') { this.at[name] = clamp(at + (ev.push === 'E' ? 1 : -1), 0, last); this.act = 0; }
                    else if (ev.push === 'S') this.act = clamp(act + 1, 0, acts.length - 1);
                    else if (ev.push === 'N') { if (act > 0) this.act = act - 1; else this.zone = 'tabs'; }
                    else if (ev.press) { if (!acts[act].stay) this.act = 0; if (this.o.onAct) this.o.onAct(row.game, acts[act].id); }
                } else if (ev.push === 'N') { if (at === 0) this.zone = 'tabs'; else this.at[name] = at - 1; }
                else if (ev.push === 'S') this.at[name] = clamp(at + 1, 0, last);
                else if (ev.push === 'E' || ev.push === 'W') this._step(row.item, ev.push === 'E' ? 1 : -1, false);
                else if (ev.press) this._step(row.item, 1, true);
            }
        }
        this.rev++;
    }

    /** the setting the focus is on, in words: { title, text } */
    help() {
        const rows = this.name === 'settings' ? this.rows() : [], row = rows[clamp(this.at.settings, 0, rows.length - 1)];
        if (!row) return null;
        const s = this.o.settings, it = row.item, label = parts(it.label), said = [];
        if (label[1]) said.push(upper(label[1]));
        if (it.type === 'choice') { const v = parts(s.display ? s.display(it.key) : String(s.get(it.key))); if (v[1]) said.push(v[0] + ': ' + v[1]); }
        return { title: label[0], text: said.join('. ') };
    }

    /** what steers the page as it is now, in a line or two: { title, lines } */
    hints() {
        const name = this.name, w = (typeof this.o.words === 'function' ? this.o.words() : this.o.words) || {};
        const pad = this.pad ? 'Gamepad: D-pad and ' + (w.ok || 'A') + ' \u00b7 ' + (w.tabs || 'LB and RB') + ' switch tabs' : w.noPad || 'BACK: the menu';
        if (name === 'add') return { lines: this.o.addHints || [] };
        if (name === 'settings') {
            const h = this.help();
            if (h && this.zone === 'page') return { title: h.title, lines: [h.text, 'Push left or right, or press, to change it'].filter(Boolean) };
            return { lines: ['Turn or push sideways: another tab \u00b7 Push down: the settings', pad] };
        }
        const rows = this.rows(), row = rows[clamp(this.at.games, 0, rows.length - 1)];
        if (!row) return { lines: ['Games come from a phone: the tab "Add games"', pad] };
        if (this.zone !== 'page') return { lines: ['Turn or push sideways: another tab \u00b7 Push down: the games', pad] };
        const acts = this.actions(row), act = clamp(this.act, 0, acts.length - 1), low = (a) => String(a.label).toLowerCase();
        if (act > 0) return { lines: ['Push up or down: the card\'s buttons \u00b7 Press: ' + low(acts[act]), pad] };
        return { lines: ['Turn: next game \u00b7 Press: ' + low(acts[0]) + (acts[1] ? ' \u00b7 Push down: ' + low(acts[1]) : ''), pad] };
    }

    /**
     * Draws the tabs and the page on r (a kit Recorder): laid out wl wide and hl high, shown k times as big with
     * its top left corner at x0, y0. info: { notice: a line to tell beside the tabs, bad: it is an error,
     * status: what else is told there (how many games), pad: the gamepad's name, null without one, undefined
     * when none is asked for }
     */
    draw(r, x0, y0, k, wl, hl, info) {
        const X = (x) => Math.round(x0 + x * k), Y = (y) => Math.round(y0 + y * k), S = (v) => Math.max(1, Math.round(v * k));
        const g = {
            r, k, wl, hl, X, Y, S,
            text: (t, x, y, size, c, o) => r.text(t, X(x), Y(y), size * k, c, o) / k,
            width: (t, size, o) => r.textWidth(t, size * k, o) / k,
        };
        g.fits = (t, size, max, o) => {
            let s = String(t);
            if (g.width(s, size, o) <= max) return s;
            while (s.length > 1 && g.width(s + '...', size, o) > max) s = s.slice(0, -1);
            return s.trim() + '...';
        };
        /** t in lines of at most `max` wide, `most` of them: broken between words, the last one cut when it has to be */
        g.wrap = (t, size, max, most, o) => {
            const words = String(t).split(/\s+/).filter(Boolean), lines = [];
            let n = 0;
            while (n < words.length && lines.length < most) {
                if (lines.length === most - 1) { lines.push(g.fits(words.slice(n).join(' '), size, max, o)); break; }      // (the last line takes the rest)
                let line = words[n++];
                while (n < words.length && g.width(line + ' ' + words[n], size, o) <= max) line += ' ' + words[n++];
                lines.push(g.fits(line, size, max, o));
            }
            return lines;
        };
        const i = info || {}, name = this.name;
        this.pad = i.pad || null;
        if (this.o.frame) this.o.frame();

        /* the app's name and the tabs (the line under the tab the page is of lies over the rule) */
        r.fillRect(X(PAD), Y(HEAD - 2), S(wl - 2 * PAD), S(2), C.rule);
        let x = PAD;
        if (this.o.name) {
            const w = Math.ceil(g.width(this.o.name, 22, { font: 'bold', literal: true, spacing: 3 * k })) + 26;
            r.strokeRoundRect(X(x), Y(20), S(w), S(36), S(8), S(2), C.edge);
            g.text(this.o.name, x + w / 2 + 1, 46, 22, C.text, { align: 'center', font: 'bold', literal: true, spacing: 3 * k });
            x += w + 40;
        }
        TABS.forEach((t, n) => {
            const sel = n === this.tab, o = sel ? { font: 'bold' } : undefined, w = Math.ceil(g.width(t[1], 30, o));
            if (sel && this.zone === 'tabs') r.strokeRoundRect(X(x - 16), Y(13), S(w + 32), S(50), S(25), S(3), C.key);
            g.text(t[1], x, 49, 30, sel ? C.key : C.dim, o);
            if (sel) r.fillRect(X(x), Y(HEAD - 5), S(w), S(5), this.accent);
            x += w + 44;
        });
        // at the right: the gamepad, and how many games there are, or what is the matter
        let end = wl - PAD;
        if (i.pad !== undefined) {
            const said = i.pad || 'No gamepad', c = i.pad ? C.good : C.dim;
            end -= g.text(said, end, 46, 22, c, { align: 'right', literal: true });
            r.circle(X(end - 16), Y(39), S(6), c);
            end -= 60;
        }
        const told = i.notice || i.status;
        if (told && end - x > 120) g.text(g.fits(told, 22, end - x, { literal: true }), end, 46, 22, i.notice && i.bad ? C.bad : C.dim, { align: 'right', literal: true });

        if (name === 'add') { if (this.o.drawAdd) this.o.drawAdd(r, x0, y0 + HEAD * k, k, wl, hl - HEAD); return; }
        if (name === 'games') this._shelf(g); else this._settings(g);
    }

    /** a game's picture: its cover, or the tile of a game without one */
    _art(g, game, x, y) {
        const id = this.o.cover ? this.o.cover(game) : 0, r = g.r;
        if (id) { r.image(id, g.X(x), g.Y(y), g.S(ART), g.S(ART)); return; }
        // a pattern of blocks, the left half mirrored in the right, and its colours, all from the game's name
        const h = hash(String(game.title || game.id).toLowerCase()), tile = TILES[h % TILES.length], b = ART / 8, at = (ART - 5 * b) / 2;
        const mid = mix(tile[0], tile[1], 0.5);
        r.fillRect(g.X(x), g.Y(y), g.S(ART), g.S(ART), tile[0]);
        for (let row = 0; row < 5; row++) {
            for (let col = 0; col < 3; col++) {
                if (!((h >>> (8 + row * 3 + col)) & 1)) continue;
                const c = (hash(game.id + row) >>> col) & 1 ? tile[1] : mid;
                [col, 4 - col].forEach((q) => r.fillRect(g.X(x + at + q * b), g.Y(y + at + row * b), g.S(b), g.S(b), c));
            }
        }
    }

    _shelf(g) {
        const { r, wl, hl, X, Y, S, text } = g, rows = this.rows();
        if (!rows.length) {
            const e = typeof this.o.empty === 'function' ? this.o.empty() : this.o.empty, lines = Array.isArray(e) ? e : (e && e.lines) || [];
            text((e && !Array.isArray(e) && e.title) || 'No games yet', PAD, HEAD + 84, 44, C.text, { font: 'bold', literal: true });
            lines.forEach((t, n) => text(g.fits(t, 28, wl - 2 * PAD, { literal: true }), PAD, HEAD + 144 + n * 42, 28, C.soft, { literal: true }));
            return;
        }
        const at = this.at.games = clamp(this.at.games, 0, rows.length - 1), row = rows[at], focus = this.zone === 'page';
        const top = HEAD + clamp(Math.round((hl - HEAD - CARD_H - 22 - RAIL) * 0.4), 12, 60);
        const about = (q) => (this.o.about ? this.o.about(q.game, !!q.last) : null) || {};

        /* the card the focus is on: its picture, what is kept of it, its name and its buttons */
        const told = about(row), acts = this.actions(row), act = clamp(this.act, 0, acts.length - 1);
        r.roundRect(X(PAD), Y(top), S(HERO_W), S(CARD_H), S(16), C.btn);
        if (focus) r.strokeRoundRect(X(PAD), Y(top), S(HERO_W), S(CARD_H), S(16), S(3), C.key);
        this._art(g, row.game, PAD + 12, top + 12);
        (told.lines || []).slice(0, 2).forEach((t, n) => text(g.fits(t, 20, ART, { literal: true }), PAD + 12, top + 302 + n * 32, 20, C.soft, { literal: true }));
        const rx = PAD + 12 + ART + 20, rw = HERO_W - 12 - ART - 20 - 20;
        if (told.tag) text(String(told.tag).toUpperCase(), rx, top + 33, 16, this.light, { font: 'bold', literal: true, spacing: 2.5 * g.k });
        // (as many lines of its name as its buttons leave room for)
        const stack = 58 + (acts.length - 1) * 60, room = CARD_H - 15 - stack - 48;
        g.wrap(row.game.title, 36, rw, clamp(Math.floor(room / 40), 1, 3), { font: 'bold', literal: true }).forEach((t, n) => text(t, rx, top + 80 + n * 40, 36, C.key, { font: 'bold', literal: true }));
        let y = top + CARD_H - 15 - stack;
        acts.forEach((a, n) => {
            const h = n ? 50 : 58, on = n === act, size = n ? 24 : 26, o = on || !n ? { font: 'bold' } : undefined;
            if (on) r.roundRect(X(rx), Y(y), S(rw), S(h), S(h / 2), this.accent); else r.strokeRoundRect(X(rx), Y(y), S(rw), S(h), S(h / 2), S(2), C.edge);
            if (on && focus && n) r.strokeRoundRect(X(rx), Y(y), S(rw), S(h), S(h / 2), S(3), C.key);
            const c = on ? C.key : C.text, icon = a.icon || (n ? null : 'play'), w = g.width(a.label, size, o) + (icon ? 32 : 0);
            let lx = rx + (rw - w) / 2;
            const cy = y + h / 2;
            if (icon === 'play') r.fill([[X(lx), Y(cy - 10)], [X(lx), Y(cy + 10)], [X(lx + 16), Y(cy)]], c);
            else if (icon === 'disc') { r.arc(X(lx + 11), Y(cy), S(9), S(11.5), 0, 360, c); r.arc(X(lx + 11), Y(cy), S(2), S(4), 0, 360, c); }
            if (icon) lx += 32;
            text(a.label, lx, cy + size * 0.36, size, c, o);
            y += h + 10;
        });

        /* the cards after it, as far as the page is wide (the last one may be cut by its edge) */
        let cx = PAD + HERO_W + GAP, n = at + 1;
        for (; n < rows.length && cx < wl; n++, cx += CARD_W + GAP) {
            const q = rows[n];
            r.roundRect(X(cx), Y(top), S(CARD_W), S(CARD_H), S(16), C.row);
            this._art(g, q.game, cx + 12, top + 12);
            g.wrap(q.game.title, 26, ART - 8, 2, { font: 'bold', literal: true }).forEach((t, l) => text(t, cx + 16, top + 306 + l * 30, 26, C.text, { font: 'bold', literal: true }));
            const note = about(q).note;
            if (note) text(g.fits(note, 20, ART - 8, { literal: true }), cx + 16, top + 366, 20, C.dim, { literal: true });
        }
        // the covers of the ones that come next, and of the one before, are asked for already
        if (this.o.cover) { for (let m = n; m < Math.min(rows.length, n + 3); m++) this.o.cover(rows[m].game); if (at > 0) this.o.cover(rows[at - 1].game); }

        /* where in the list the focus is: its number, and the letters the titles begin with */
        const ry = top + CARD_H + 22;
        if (ry + RAIL > hl) return;
        let lx = PAD + text(String(at + 1), PAD, ry + 28, 22, C.text, { font: 'bold', literal: true }) + 6;
        lx += text('of ' + rows.length, lx, ry + 28, 22, C.dim, { literal: true }) + 26;
        r.fillRect(X(lx), Y(ry + 9), S(2), S(22), '#2e343c');
        lx += 28;
        const letters = [], here = letter(row.game.title);
        (this.o.games ? this.o.games() : []).forEach((q) => { const c = letter(q.title); if (letters.indexOf(c) < 0) letters.push(c); });
        letters.forEach((c) => {
            if (lx + 40 > wl - PAD) return;
            if (c === here) { r.circle(X(lx + 8), Y(ry + 20), S(17), this.accent); text(c, lx + 8, ry + 28, 22, C.key, { align: 'center', font: 'bold', literal: true }); }
            else text(c, lx + 8, ry + 28, 22, C.dim, { align: 'center', literal: true });
            lx += 38;
        });
    }

    _settings(g) {
        const { r, wl, hl, X, Y, S, text } = g, rows = this.rows(), s = this.o.settings;
        if (!rows.length) return;
        const at = this.at.settings = clamp(this.at.settings, 0, rows.length - 1), focus = this.zone === 'page';
        // by their groups, in the order those first come; in two columns, split where the longer of the two is shortest
        const groups = [];
        rows.forEach((row, n) => { const name = row.item.group || 'More'; let q = groups.find((v) => v.name === name); if (!q) groups.push(q = { name, rows: [] }); q.rows.push(n); });
        const high = (q) => GROUP + GROUP_GAP + q.rows.length * (ROW + ROW_GAP), total = groups.reduce((n, q) => n + high(q), 0);
        let split = 1, least = Infinity, sum = 0;
        groups.forEach((q, n) => { sum += high(q); const longer = Math.max(sum, total - sum); if (longer < least) { least = longer; split = n + 1; } });
        const cols = [groups.slice(0, split), groups.slice(split)];
        const top = HEAD + 6, room = hl - top - 2, colW = (wl - 2 * PAD - COLS_GAP) / 2;
        // where each line goes; a column longer than the page is moved up as far as the setting in focus needs
        // (the other column stays as it is: one that fits is never moved)
        const lines = [], tall = [0, 0];
        cols.forEach((col, c) => {
            let y = 0;
            col.forEach((q) => {
                lines.push({ c, y, head: q.name }); y += GROUP + GROUP_GAP;
                q.rows.forEach((n) => { lines.push({ c, y, row: n }); y += ROW + ROW_GAP; });
            });
            tall[c] = y;
        });
        const mine = lines.find((l) => l.row === at);
        const shift = tall.map((t, c) => (t > room && mine && mine.c === c ? clamp(mine.y + ROW + ROW_GAP + 40 - room, 0, t - room) : 0));
        lines.forEach((l) => {
            const x = PAD + l.c * (colW + COLS_GAP), y = top + l.y - shift[l.c];
            if (y < top || y + (l.head ? GROUP : ROW) > top + room) return;
            if (l.head) { text(String(l.head).toUpperCase(), x + 18, y + GROUP_GAP + 19, 16, C.dim, { font: 'bold', spacing: 2.5 * g.k }); return; }
            const it = rows[l.row].item, on = focus && l.row === at, v = s.get(it.key), base = y + ROW / 2 + 9;
            r.roundRect(X(x), Y(y), S(colW), S(ROW), S(10), on ? C.btn : C.row);
            if (on) r.strokeRoundRect(X(x), Y(y), S(colW), S(ROW), S(10), S(3), C.key);
            let end = x + colW - 18;
            if (it.type === 'bool') {
                // a switch
                r.roundRect(X(end - 56), Y(y + 9), S(56), S(28), S(14), v ? this.accent : C.edge);
                r.circle(X(v ? end - 14 : end - 42), Y(y + 23), S(10), C.key);
                end -= 70;
                end -= text(v ? 'On' : 'Off', end, base, 24, v ? C.soft : C.dim, { align: 'right' }) + 20;
            } else {
                const shown = g.fits(parts(s.display ? s.display(it.key) : String(v))[0], 24, colW * 0.52, { literal: true });
                if (on) {
                    // one value of several: the ways to the others
                    r.line(X(end - 8), Y(y + 15), X(end), Y(y + 23), S(3), C.key); r.line(X(end), Y(y + 23), X(end - 8), Y(y + 31), S(3), C.key);
                    end -= 24;
                    end -= text(shown, end, base, 24, C.key, { align: 'right', font: 'bold', literal: true }) + 16;
                    r.line(X(end), Y(y + 15), X(end - 8), Y(y + 23), S(3), C.dim); r.line(X(end - 8), Y(y + 23), X(end), Y(y + 31), S(3), C.dim);
                    end -= 28;
                } else end -= text(shown, end, base, 24, C.soft, { align: 'right', literal: true }) + 20;
            }
            text(g.fits(parts(it.label)[0], 24, end - x - 18, on ? { font: 'bold' } : undefined), x + 18, base, 24, on ? C.key : C.text, on ? { font: 'bold' } : undefined);
        });
    }

    /**
     * The four touch buttons under the page (the head unit's own, hidden: where they are, they are), and beside
     * them what steers the page. btns: [{ x, y, w, h, lit }] in the order next tab, a step back, a step on, the
     * press; hint: { x, y, w } where the words go, or null when there is no room. In screen pixels.
     */
    drawBar(r, btns, hint) {
        const name = this.name, games = name === 'games', dead = name === 'add' || !this.rows().length;
        btns.forEach((b, n) => {
            const off = n > 0 && dead, c = off ? C.faint : C.text, cx = b.x + b.w / 2, cy = b.y + b.h / 2;
            r.roundRect(b.x, b.y, b.w, b.h, 16, off ? C.off : b.lit ? this.accent : C.btn);
            r.strokeRoundRect(b.x, b.y, b.w, b.h, 16, 2, off ? C.rule : C.edge);
            if (n === 0 || n === 3) { r.text(n === 0 ? 'TABS' : games ? 'PLAY' : 'OK', cx, cy + 15, 40, c, { align: 'center', font: 'bold' }); return; }
            // an arrow: to the card before or after, or a setting up or down
            const d = n === 1 ? -1 : 1;
            if (games || name === 'add') { r.line(cx - 7 * d, cy - 15, cx + 7 * d, cy, 5, c); r.line(cx + 7 * d, cy, cx - 7 * d, cy + 15, 5, c); }
            else { r.line(cx - 15, cy - 7 * d, cx, cy + 7 * d, 5, c); r.line(cx, cy + 7 * d, cx + 15, cy - 7 * d, 5, c); }
        });
        if (!hint) return;
        const h = this.hints(), fits = (t, size, o) => {
            let s = String(t);
            if (r.textWidth(s, size, o) <= hint.w) return s;
            while (s.length > 1 && r.textWidth(s + '...', size, o) > hint.w) s = s.slice(0, -1);
            return s.trim() + '...';
        };
        if (h.title) {
            r.text(fits(h.title, 30, { font: 'bold' }), hint.x, hint.y + 28, 30, C.key, { font: 'bold' });
            (h.lines || []).slice(0, 2).forEach((t, n) => r.text(fits(t, 22, { literal: true }), hint.x, hint.y + 62 + n * 30, 22, n ? C.dim : C.soft, { literal: true }));
        } else (h.lines || []).slice(0, 2).forEach((t, n) => r.text(fits(t, 24, { literal: true }), hint.x, hint.y + 40 + n * 40, 24, C.dim, { literal: true }));
    }
}

module.exports = { Tabs, TABS, HEAD, PAD, ART, CARD_W, CARD_H, HERO_W, parts, letter };
