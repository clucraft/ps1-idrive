'use strict';
/**
 * game.js - one game in the emulator, seen from the app.
 *
 * The emulator is not in the app: a PlayStation is too much for the head unit's Node 8, so it is a program of its
 * own (ps1-core: PCSX-ReARMed with a recompiler), started by the PS1 game loader for as long as this connection
 * lasts. The app asks for a game on a new connection to the loader ("play"); after the loader's one line of
 * answer the connection is the emulator's, and carries packets (corelink.js; core/ps1_core.c says what they are).
 *
 *   const g = new Game({ socket, log, onGame, onPicture, onSound, onFigures, onDisc, onEnd });
 *   g.start(id, { resume, vars })     ask for the game `id` of the loader's list
 *   g.step                            'asking' | 'loading' | 'ready' | 'ended'
 *   g.info                            what the emulator said of the game: { fps, rate, discs, disc, pal, resumed, id, ... }
 *   g.run(true / false)               let it run, or hold it (held, it makes no pictures and no sound)
 *   g.pad(kind, buttons, lx, ly, rx, ry)   the gamepad in port 1 (sent when it is another than before)
 *   g.save()   g.reset()   g.disc(n)   g.sound(on)   g.vars({ key: value })
 *   g.stop(save) -> Promise           ask it to leave (writing where the game is, with save), and wait until it has
 *
 *   onPicture(w, h, pixels)   pixels: RGBA, valid until the picture after the next arrives (corelink.js)
 *   onSound(bytes)            S16LE stereo at info.rate
 *   onEnd(why)                it ended by itself: why is a sentence for the screen, or null when it was asked to
 *
 * While it is connected the emulator is told twice a second that the app is there: an app that is put away, or
 * stuck, has its game held and saved by the emulator itself after three seconds of silence.
 */
const net = require('net');
const link = require('./corelink');

const SOCKET = '/run/clucraft-ps1-loader.sock';
const BEAT_MS = 500;
const START_MS = 60000;             // the loader and the emulator have this long to say the game is loaded
const LOG_LINES = 60;               // of the emulator's own lines, a game

class Game {
    constructor(opts) {
        this.o = opts || {};
        this.log = this.o.log || console;
        this.socket = this.o.socket || SOCKET;
        this.step = 'off';
        this.info = null;
        this.name = null;
        this.conn = null;
        this.beat = null;
        this.timer = null;
        this.running = false;
        this.lastPad = '';
        this.lines = 0;
        this.asked = false;             // asked to leave: its end is not an error
        this.waiters = [];
        this.pictures = 0;
        this.told = {};                 // the emulator's options as it was told them
        this.wantDisc = null;           // the disc on its way in, until the emulator says it is
        this.soundOn = null;
    }

    _tell(name, a, b, c) { const f = this.o[name]; if (f) { try { f(a, b, c); } catch (e) { this.log.error('game: ' + name, e); } } }

    _send(buf) { const c = this.conn; if (c && !c.destroyed && this.step !== 'ended' && this.step !== 'asking') { try { c.write(buf); } catch (e) { /* going */ } } }

    _end(why) {
        if (this.step === 'ended') return;
        this.step = 'ended';
        clearInterval(this.beat);
        clearTimeout(this.timer);
        const c = this.conn;
        this.conn = null;
        if (c) c.destroy();
        const w = this.waiters;
        this.waiters = [];
        w.forEach((f) => f());
        this._tell('onEnd', this.asked ? null : why || 'The emulator stopped');
    }

    start(id, opts) {
        if (this.step !== 'off') return;
        const o = opts || {};
        this.step = 'asking';
        let c;
        try { c = net.connect(this.socket); } catch (e) { return this._end('The PS1 game loader is not there'); }
        this.conn = c;
        this.timer = setTimeout(() => this._end('The game did not start: the emulator took too long'), START_MS);
        let head = Buffer.alloc(0);
        const reader = new link.Reader((type, p) => this._packet(type, p), (why) => this._end('The emulator sent ' + why));
        Object.assign(this.told, o.vars || {});
        c.on('connect', () => c.write(JSON.stringify({ cmd: 'play', id, resume: o.resume !== false, vars: o.vars || {} }) + '\n'));
        c.on('data', (d) => {
            if (this.conn !== c) return;
            if (this.step !== 'asking') return reader.push(d);
            // the loader's one line; what follows it is the emulator's
            head = head.length ? Buffer.concat([head, d]) : d;
            const nl = head.indexOf(10);
            if (nl < 0) { if (head.length > 65536) this._end('The PS1 game loader answered with something else'); return; }
            let a = null;
            try { a = JSON.parse(head.slice(0, nl).toString('utf8')); } catch (e) { /* below */ }
            const rest = head.slice(nl + 1);
            head = null;
            if (!a || !a.ok) return this._end(a && a.error ? String(a.error) : 'The PS1 game loader answered with something else');
            this.name = a.play && a.play.name ? String(a.play.name) : null;
            this.step = 'loading';
            this.beat = setInterval(() => this._send(link.packet('T')), BEAT_MS);
            if (rest.length) reader.push(rest);
        });
        c.on('error', (e) => {
            if (this.conn !== c) return;
            const code = e.code || '';
            this._end(code === 'ENOENT' || code === 'ECONNREFUSED' || code === 'ENOTSOCK' ? 'This needs the PS1 game loader (MGU Store), and one restart of the head unit after its install'
                : code === 'EACCES' || code === 'EPERM' ? 'The PS1 game loader does not know this app yet: restart the head unit once' : this.step === 'ready' ? 'The emulator stopped' : 'The game did not start (' + (code || e.message) + ')');
        });
        c.on('close', () => { if (this.conn === c) this._end(this.step === 'ready' ? 'The emulator stopped' : 'The game did not start: the emulator ended'); });
    }

    _packet(type, p) {
        if (type === 'f') {
            if (p.length < 8) return;
            const w = p.readUInt16LE(0), h = p.readUInt16LE(2);
            if (p.length !== 8 + w * h * 4) return;
            this.pictures++;
            this._tell('onPicture', w, h, p.slice(8));
        } else if (type === 'a') this._tell('onSound', p);
        else if (type === 't') {
            const t = link.json(p);
            if (!t) return;
            // (an emulator that heard nothing for three seconds holds the game by itself: it is let go again)
            if (this.running && t.run === 0 && this.step === 'ready') this._send(link.byte('R', 1));
            this._tell('onFigures', t);
        }
        else if (type === 'g') {
            const g = link.json(p);
            clearTimeout(this.timer);
            if (!g || !g.ok) return this._end((g && g.error ? String(g.error) : 'The emulator could not load this game').replace(/^unsupported\/invalid CD image.*/, 'Not a PlayStation disc this emulator can read'));
            this.info = g;
            this.step = 'ready';
            this._tell('onGame', g);
        } else if (type === 'l') { if (this.lines++ < LOG_LINES) this.log.info('ps1 core: ' + p.toString('utf8').slice(0, 300)); }
        else if (type === 'd') { const d = link.json(p); if (d && this.info) { this.info.disc = d.disc; this.info.discs = d.discs; } this.wantDisc = null; this._tell('onDisc', d); }
        else if (type === 's') { const s = link.json(p); if (s && !s.ok) this.log.warn('ps1: the emulator could not save where the game is'); }
        else if (type === 'e') { this.asked = true; }
    }

    run(on) {
        if (this.step !== 'ready' || this.running === !!on) return;
        this.running = !!on;
        this._send(link.byte('R', on ? 1 : 0));
    }

    pad(kind, buttons, lx, ly, rx, ry) {
        if (this.step !== 'ready') return;
        const key = kind + ',' + buttons + ',' + lx + ',' + ly + ',' + rx + ',' + ry;
        if (key === this.lastPad) return;
        this.lastPad = key;
        this._send(link.pad(0, kind, buttons, lx, ly, rx, ry));
    }

    save() { if (this.step === 'ready') this._send(link.packet('S')); }
    reset() { if (this.step === 'ready') this._send(link.packet('X')); }
    /** another disc of the game: the lid opens now, and closes on disc n after a second of the game running */
    disc(n) { if (this.step === 'ready') { this.wantDisc = n; this._send(link.byte('C', n)); } }
    /** the emulator's options ({ key: value }): those that are others than it was told last are told */
    vars(v) {
        if (this.step !== 'ready') return;
        Object.keys(v || {}).forEach((k) => { if (this.told[k] !== v[k]) { this.told[k] = v[k]; this._send(link.text('V', k + '=' + v[k])); } });
    }
    sound(on) { if (this.step === 'ready' && this.soundOn !== !!on) { this.soundOn = !!on; this._send(link.byte('A', on ? 1 : 0)); } }

    /** asks it to leave, and resolves when it has (or after three seconds: then the connection is cut) */
    stop(save) {
        if (this.step === 'ended' || this.step === 'off') { this.step = 'ended'; return Promise.resolve(); }
        this.asked = true;
        return new Promise((resolve) => {
            this.waiters.push(resolve);
            if (this.step === 'ready' || this.step === 'loading') this._send(link.byte('Q', save === false ? 0 : 1));
            else this._end(null);
            setTimeout(() => this._end(null), 3000);
        });
    }
}

module.exports = { Game, SOCKET };
