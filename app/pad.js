'use strict';
/**
 * pad.js - the app's side of a USB gamepad.
 *
 * The app cannot read one itself: the head unit's kernel has no gamepad driver, and its USB devices are not
 * an app's to open. The PS1 game loader (loader/ in the repository; "PS1 game loader" in the MGU Store) reads
 * the pad and tells what it holds over the socket the app also asks for "Add games from a phone" on
 * (loader/service.js, loader/pad.js). This is the asking, and the Xbox pad as the PlayStation's.
 *
 *   const pad = new Pad({ socket, log, onChange, onButtons, digital: () => false });
 *   pad.start();         the game's screen is up: ask for a pad, and keep asking while it is
 *   pad.stop();          it is gone: the loader lets go of the pad
 *   pad.mask             the PlayStation pad's buttons the gamepad holds now (corelink PAD bits; 0 when it lets go)
 *   pad.lx ly rx ry      its sticks as the emulator wants them: -32768 to 32767, right and DOWN the greater numbers
 *   onChange()           any of those is another than before
 *   onButtons(buttons)   the gamepad's own buttons (XPAD masks, the left stick counted as the D-pad): for the tabs
 *                        (tabs.js), and for the way out of a game, which no PlayStation button can be
 *   pad.name             the pad's name while one is plugged in, else null
 *   pad.sony             true while that pad is a PlayStation 5 pad (DualSense): the loader tells it in the Xbox
 *                        pad's terms, by position, so Cross is Cross again here and nothing below changes for it
 *
 * Xbox pad -> PlayStation pad, by where a button is: the two pads have the same shape, and every button of the
 * one has its place on the other.
 *
 *     A (bottom)   Cross            LB, RB                L1, R1
 *     B (right)    Circle           the triggers          L2, R2 (pulled a third of the way)
 *     X (left)     Square           the sticks pressed    L3, R3
 *     Y (top)      Triangle         View, Menu            Select, Start
 *     D-pad        the D-pad        the sticks            the sticks
 *
 * opts.digital() true: the pad is a PlayStation pad of the first kind, which has no sticks. Then the left stick
 * is the D-pad too, as it is on the tabs.
 *
 * Both sticks pressed in together, or the Xbox button, are the way out of a game (main.js); pressed together the
 * two are not L3 and R3.
 */
const net = require('net');
const { PAD } = require('./corelink');

const SOCKET = '/run/clucraft-ps1-loader.sock';
const RETRY_MS = 5000;
/** a pad's buttons as the loader tells them (loader/pad.js has the same) */
const XPAD = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, A: 0x10, B: 0x20, X: 0x40, Y: 0x80, START: 0x100, SELECT: 0x200, L: 0x400, R: 0x800,
    LS: 0x1000, RS: 0x2000, GUIDE: 0x4000 };           // the sticks pressed in, the Xbox button
const TRIGGER = 85;                 // of 255: a trigger pulled this far is L2 or R2
const REST = 14;                    // of 127: a stick nearer its middle than this is in its middle

const MAP = [[XPAD.UP, PAD.UP], [XPAD.DOWN, PAD.DOWN], [XPAD.LEFT, PAD.LEFT], [XPAD.RIGHT, PAD.RIGHT],
    [XPAD.A, PAD.CROSS], [XPAD.B, PAD.CIRCLE], [XPAD.X, PAD.SQUARE], [XPAD.Y, PAD.TRIANGLE],
    [XPAD.L, PAD.L1], [XPAD.R, PAD.R1], [XPAD.START, PAD.START], [XPAD.SELECT, PAD.SELECT]];

/** the way out of a game: both sticks pressed in, or the Xbox button */
const wantsOut = (b) => !!((b & XPAD.LS && b & XPAD.RS) || (b & XPAD.GUIDE));

/** the gamepad's buttons and triggers (0 to 255) -> the PlayStation pad's */
function toPs1(b, lt, rt) {
    let m = 0;
    for (let i = 0; i < MAP.length; i++) if (b & MAP[i][0]) m |= MAP[i][1];
    if (lt >= TRIGGER) m |= PAD.L2;
    if (rt >= TRIGGER) m |= PAD.R2;
    if (!(b & XPAD.LS && b & XPAD.RS)) { if (b & XPAD.LS) m |= PAD.L3; if (b & XPAD.RS) m |= PAD.R3; }
    return m;
}

/** a stick as the loader tells it (x, y: -128 to 127, up the greater y) -> [x, y] for the emulator (down the greater y) */
function stick(x, y) {
    if (x * x + y * y < REST * REST) return [0, 0];
    const wide = (v) => Math.max(-32768, Math.min(32767, v * 258));
    return [wide(x), wide(-y) || 0];
}

class Pad {
    constructor(opts) {
        this.o = opts || {};
        this.log = this.o.log || console;
        this.socket = this.o.socket || SOCKET;
        this.wanted = false;
        this.conn = null;
        this.retry = null;
        this.mask = 0;
        this.lx = this.ly = this.rx = this.ry = 0;
        this.buttons = 0;
        this.last = null;               // the loader's last word of the pad: { buttons, state }
        this.name = null;
        this.kind = null;               // what the loader calls the pad that is plugged in: 'gip' (an Xbox pad), 'dualsense'
        this.given = false;             // the loader cannot read this pad: not asked again
        this.said = '';
    }

    /** a PlayStation pad is plugged in: its buttons have the game's own names (for what the screen says) */
    get sony() { return this.name !== null && this.kind === 'dualsense'; }

    _say(s) { if (s !== this.said) { this.said = s; this.log.info('gamepad: ' + s); } }

    /** p: the loader's word of the pad ({ buttons, state }); null: let go, or no pad */
    _take(p) {
        this.last = p;
        const b = p ? p.buttons | 0 : 0, s = p && p.state ? p.state : null, was = this.buttons;
        const digital = !!(this.o.digital && this.o.digital());
        // (the buttons as they are pressed where there are sticks; with the left stick counted in where there are none)
        const m = toPs1(s && !digital ? s.b | 0 : b, s ? s.lt | 0 : 0, s ? s.rt | 0 : 0);
        const l = s && !digital ? stick(s.lx | 0, s.ly | 0) : [0, 0], r = s && !digital ? stick(s.rx | 0, s.ry | 0) : [0, 0];
        const changed = m !== this.mask || l[0] !== this.lx || l[1] !== this.ly || r[0] !== this.rx || r[1] !== this.ry;
        this.buttons = b;
        this.mask = m; this.lx = l[0]; this.ly = l[1]; this.rx = r[0]; this.ry = r[1];
        // (the game's first: a button that chooses a game on the tabs is known as held when the game starts)
        if (changed && this.o.onChange) { try { this.o.onChange(); } catch (e) { this.log.error('gamepad: onChange', e); } }
        if (b !== was && this.o.onButtons) { try { this.o.onButtons(b); } catch (e) { this.log.error('gamepad: onButtons', e); } }
    }

    /** the setting of the pad's kind changed: what it holds, read anew */
    again() { this._take(this.last); }

    start() {
        if (this.wanted) return;
        this.wanted = true;
        this.given = false;
        this._connect();
    }

    stop() {
        if (!this.wanted) return;
        this.wanted = false;
        clearTimeout(this.retry);
        const c = this.conn;
        this.conn = null;
        if (c) c.destroy();
        this.name = null;
        this._take(null);
    }

    _again() {
        clearTimeout(this.retry);
        if (this.wanted && !this.given) this.retry = setTimeout(() => this._connect(), RETRY_MS);
    }

    _connect() {
        if (!this.wanted || this.conn || this.given) return;
        let c;
        try { c = net.connect(this.socket); } catch (e) { return this._again(); }
        this.conn = c;
        let text = '';
        c.setEncoding('utf8');
        c.on('connect', () => c.write('{"cmd":"pad"}\n'));
        c.on('data', (d) => {
            if (this.conn !== c) return;
            text += d;
            if (text.length > 65536) { c.destroy(); return; }
            for (let nl = text.indexOf('\n'); nl >= 0; nl = text.indexOf('\n')) {
                const line = text.slice(0, nl);
                text = text.slice(nl + 1);
                let m = null;
                try { m = JSON.parse(line); } catch (e) { continue; }
                if (!m) continue;
                const p = m.pad;
                // a loader that cannot read this pad says why
                if (m.ok === false || (p && p.error)) {
                    this._say(String((p && p.error) || m.error || 'the PS1 game loader refused'));
                    this.given = true;
                    this.name = null;
                    this._take(null);
                    c.destroy();
                    return;
                }
                if (!p || !p.on) continue;
                this.name = typeof p.name === 'string' ? p.name : null;
                this.kind = typeof p.kind === 'string' ? p.kind : null;
                this._say(this.name ? this.name + ' plugged in' : 'none plugged in');
                this._take(this.name ? { buttons: p.buttons | 0, state: p.state && typeof p.state === 'object' ? p.state : null } : null);
            }
        });
        const gone = () => {
            if (this.conn !== c) return;
            this.conn = null;
            this.name = null;
            this._take(null);
            this._again();
        };
        // (no socket: the loader is not installed, and a pad needs it; it is asked again in case it is on its way)
        c.on('error', gone);
        c.on('close', gone);
    }
}

module.exports = { Pad, XPAD, toPs1, stick, wantsOut, SOCKET, TRIGGER, REST };
