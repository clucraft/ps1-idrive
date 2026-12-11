'use strict';
/**
 * library.js - the games, as the PS1 game loader knows them.
 *
 * The app keeps no game itself. A PlayStation game is a disc of hundreds of megabytes; an app's data folder is
 * small and is emptied when the app crashes. The PS1 game loader (loader/ in the repository; "PS1 game loader" in
 * the MGU Store) keeps them in its own folder, finds the ones on a USB stick, and runs the emulator on them:
 * this asks it for the list (loader/service.js, "games") and remembers which game was played last.
 *
 *   const lib = new Library({ socket, dataDir, log, onChange });
 *   lib.refresh();     ask again (the answer comes later; onChange when the list is another than before)
 *   lib.games          [{ id, title, where: 'car' | 'usb' | 'own', stick, discs, size, state, card, note, cover, art }]
 *                      (cover: the loader has the game's cover, as small as a card shows it; art: it has none, but
 *                      the game brought a picture on its USB stick. Both name what to ask the loader for: picture())
 *   lib.picture(what, max)   a Promise of that picture's bytes, a PNG (covers.js asks, when the card comes on screen)
 *   lib.bios           names of the BIOS files the loader has
 *   lib.check          what the emulator said when the loader had it check itself on this machine: "ok ps1-core ...:
 *                      120 frames in 310 ms, ..." (two seconds of its test program, as fast as they go), or
 *                      "failed: why"; null while that is not known yet
 *   lib.loader         'asking' | 'ok' | 'missing' (not installed, or not started since its install) |
 *                      'refused' (installed before the app: a restart of the head unit settles it) | 'failed'
 *   lib.error          what the loader said, with 'failed'
 *   lib.last()         the game played last, if it is still there
 *   lib.setLast(game)
 */
const fs = require('fs');
const net = require('net');
const path = require('path');

const SOCKET = '/run/clucraft-ps1-loader.sock';
const ANSWER_MS = 8000;
const PICTURE = /^(cover|art):/;      // what a game's cover and art are named by here: the kind, and the game's id
const mb = (n) => (n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : Math.max(1, Math.round(n / 1048576)) + ' MB');

/** one question, one line back: cb(error, answer). error has .code for a socket that is not there or not ours. */
function ask(socket, question, cb) {
    let c, text = '', done = false;
    const end = (e, a) => { if (done) return; done = true; clearTimeout(timer); if (c) c.destroy(); cb(e, a); };
    const timer = setTimeout(() => end(new Error('no answer')), ANSWER_MS);
    try { c = net.connect(socket); } catch (e) { return end(e); }
    c.setEncoding('utf8');
    c.on('connect', () => c.write(JSON.stringify(question) + '\n'));
    c.on('data', (d) => {
        text += d;
        const nl = text.indexOf('\n');
        if (nl < 0) { if (text.length > 4 * 1024 * 1024) end(new Error('too long an answer')); return; }
        let a = null;
        try { a = JSON.parse(text.slice(0, nl)); } catch (e) { /* below */ }
        end(a ? null : new Error('not an answer'), a);
    });
    c.on('error', (e) => end(e));
    c.on('close', () => end(new Error('no answer')));
}

class Library {
    constructor(opts) {
        this.o = opts || {};
        this.log = this.o.log || console;
        this.socket = this.o.socket || SOCKET;
        this.games = [];
        this.bios = [];
        this.free = -1;
        this.core = true;
        this.check = null;
        this.loader = 'asking';
        this.error = null;
        this.asking = false;
        this.key = '';
        this.lastFile = this.o.dataDir ? path.join(this.o.dataDir, 'last.json') : null;
        this._last = null;
        if (this.lastFile) { try { this._last = JSON.parse(fs.readFileSync(this.lastFile, 'utf8')); } catch (e) { /* none yet */ } }
    }

    _changed() { if (this.o.onChange) { try { this.o.onChange(); } catch (e) { this.log.error('library: onChange', e); } } }

    refresh() {
        if (this.asking) return;
        this.asking = true;
        ask(this.socket, { cmd: 'games' }, (e, a) => {
            this.asking = false;
            const before = this.key;
            if (e) {
                const code = e.code || '';
                this.loader = code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'ENOTSOCK' ? 'missing' : code === 'EACCES' || code === 'EPERM' ? 'refused' : 'failed';
                this.error = this.loader === 'failed' ? String(e.message || e) : null;
                this.games = [];
            } else if (!a.ok) {
                // (a loader that does not know the word is not this app's loader)
                this.loader = 'failed';
                this.error = String(a.error || 'the PS1 game loader refused');
                this.games = [];
            } else {
                this.loader = 'ok';
                this.error = null;
                this.core = a.core !== false;
                this.check = typeof a.check === 'string' ? a.check : null;
                this.bios = Array.isArray(a.bios) ? a.bios.map(String) : [];
                this.free = typeof a.free === 'number' ? a.free : -1;
                this.games = (Array.isArray(a.games) ? a.games : []).filter((g) => g && typeof g.id === 'string').map((g) => {
                    const where = g.where === 'usb' ? 'USB stick' : g.where === 'own' ? 'comes with the app' : 'in the car';
                    const parts = [where];
                    if (g.discs > 1) parts.push(g.discs + ' discs');
                    if (g.where !== 'own' && g.size > 0) parts.push(mb(g.size));
                    return { id: g.id, title: String(g.name || g.id), where: g.where, stick: g.stick || null, discs: g.discs | 0 || 1, size: Number(g.size) || 0,
                        state: !!g.state, card: !!g.card, note: parts.join(', '),
                        // (a loader from before covers says neither)
                        cover: g.cover === true ? 'cover:' + g.id : null, art: g.art === true && g.cover !== true ? 'art:' + g.id : null };
                });
            }
            this.key = this.loader + '|' + (this.error || '') + '|' + this.games.map((g) => g.id + (g.state ? '+' : '') + (g.card ? 'm' : '') + (g.cover ? 'c' : g.art ? 'a' : '')).join('/') + '|' + this.bios.join('/') + '|' + (this.check || '');
            if (this.key !== before) {
                this.log.info('ps1: the PS1 game loader: ' + (this.loader === 'ok' ? this.games.length + ' game(s), ' + (this.bios.length ? 'BIOS ' + this.bios.join(', ') : 'no BIOS file') +
                    (this.free >= 0 ? ', room for ' + mb(this.free) : '') + (this.core ? '' : ', NO EMULATOR in it') + (this.check ? '; the emulator checked itself: ' + this.check : '') : this.loader + (this.error ? ': ' + this.error : '')));
                this._changed();
            }
        });
    }

    /**
     * A game's picture, from the loader, which keeps the covers as it keeps the games: a Promise of a PNG's bytes,
     * no more than `max`. what: a game's `cover` or `art`.
     */
    picture(what, max) {
        return new Promise((resolve, reject) => {
            if (!PICTURE.test(String(what))) return reject(new Error('no picture'));
            ask(this.socket, { cmd: 'cover', id: String(what).replace(PICTURE, '') }, (e, a) => {
                if (e) return reject(e);
                if (!a.ok || typeof a.png !== 'string') return reject(new Error(String(a.error || 'no cover')));
                const b = Buffer.from(a.png, 'base64');
                return b.length && b.length <= max ? resolve(b) : reject(new Error('bigger than ' + (max >> 10) + ' KB'));
            });
        });
    }

    /** the game played last, when it is in the list (a stick pulled out: not there) */
    last() {
        if (!this._last) return null;
        return this.games.filter((g) => g.id === this._last.id)[0] || null;
    }

    setLast(g) {
        this._last = { id: g.id, title: g.title };
        if (!this.lastFile) return;
        try { fs.writeFileSync(this.lastFile, JSON.stringify(this._last)); } catch (e) { this.log.warn('ps1: ' + this.lastFile + ': ' + e.message); }
    }
}

module.exports = { Library, ask, SOCKET, mb };
