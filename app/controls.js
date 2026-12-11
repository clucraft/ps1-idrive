'use strict';
/**
 * controls.js - the iDrive controller and the screen's buttons -> the PS1 pad.
 *
 * The controller is not a gamepad: one direction at a time, one held button, taps for two more. That steers
 * the tabs and is enough for a slow game; the rest want a USB gamepad (pad.js), whose buttons come in here
 * through setExternal().
 *
 * Controller (the car's FrontCCU.statusRotaryEncoderState, or the same events from the renderer
 * while the game holds the controller):
 *   push up / right / down / left   the D-pad, held while pushed
 *   press                           Cross, held while pressed        (setting "press")
 *   turn right, one click           a tap of Circle                  (setting "turnR")
 *   turn left, one click            a tap of Start                   (setting "turnL")
 *
 * Buttons (the HMI's bar buttons under the picture: a finger on the touchscreen): a tap of
 * Start, Circle, Cross or Select.
 *
 * A tap holds its button for TAP frames and lets go for GAP frames, so turning the knob several
 * clicks gives that many presses (rapid fire). mask() is asked once for every frame the screen shows (the taps
 * count those); peek() says the same between two frames, when the other pad changes.
 * A push or press that is over before the game's next frame still reaches it, for SEEN frames.
 * setExternal() takes the buttons of another pad: a USB gamepad's (pad.js). They are let go when the game stops.
 *
 * While no game runs and the screen shows its tabs (tabs.js), navigate(true) has the same controller and
 * buttons steer those: opts.nav gets { turn: clicks }, { push: 'N' | 'E' | 'S' | 'W' }, { press: true }, and
 * for the four buttons a push up, a push down, a press and { tab: 1 }. What is still held when a game starts
 * (the press that chose it) is not the game's until it was let go once.
 */
const { PAD: BTN } = require('./corelink');

// FrontRotaryEncoderDeflection / FrontRotaryEncoderPushButton: the SDK hands enums over by name
// (numbers accepted too), as in apps/doom/controls.js
const DEFL = { MITTELSTELLUNG: 0, NORD_KURZ_GEDRUECKT: 1, NORD_LANG_GEDRUECKT: 2, NORD_UNWIRKSAM: 3, OST_KURZ_GEDRUECKT: 4,
    OST_LANG_GEDRUECKT: 5, OST_UNWIRKSAM: 6, SUED_KURZ_GEDRUECKT: 7, SUED_LANG_GEDRUECKT: 8, SUED_UNWIRKSAM: 9,
    WEST_KURZ_GEDRUECKT: 10, WEST_LANG_GEDRUECKT: 11, WEST_UNWIRKSAM: 12, SIGNAL_UNGUELTIG: 15 };
const PUSH = { KEINE_BETAETIGUNG: 0, DREHGEBER_KURZ_GEDRUECKT: 1, DREHGEBER_LANG_GEDRUECKT: 2, UNWIRKSAM: 3, SIGNAL_UNGUELTIG: 15 };
const num = (v, names) => (typeof v === 'number' ? v : v != null && names[v] != null ? names[v] : 15);
const DIR = { 1: BTN.UP, 2: BTN.UP, 4: BTN.RIGHT, 5: BTN.RIGHT, 7: BTN.DOWN, 8: BTN.DOWN, 10: BTN.LEFT, 11: BTN.LEFT };
const BY_NAME = { cross: BTN.CROSS, circle: BTN.CIRCLE, square: BTN.SQUARE, triangle: BTN.TRIANGLE, l1: BTN.L1, r1: BTN.R1, l2: BTN.L2, r2: BTN.R2,
    start: BTN.START, select: BTN.SELECT, none: 0 };
const BAR = { BTN_SELECT: BTN.SELECT, BTN_START: BTN.START, BTN_CIRCLE: BTN.CIRCLE, BTN_CROSS: BTN.CROSS };
// the same four while the tabs show, as they lie on the screen: the next tab, a step back, a step on, choose
// (tabs.js draws them so; the NES and SNES apps have them in the same places)
const BAR_NAV = { BTN_START: { tab: 1 }, BTN_CIRCLE: { step: -1 }, BTN_CROSS: { step: 1 }, BTN_SELECT: { press: true } };
const PUSHED = { [BTN.UP]: 'N', [BTN.RIGHT]: 'E', [BTN.DOWN]: 'S', [BTN.LEFT]: 'W' };
const TAPPED = [BTN.CROSS, BTN.CIRCLE, BTN.SQUARE, BTN.TRIANGLE, BTN.L1, BTN.R1, BTN.L2, BTN.R2, BTN.START, BTN.SELECT];
const TAP = 5, GAP = 4, QUEUE = 6;         // frames held, frames let go, taps waiting at most
const SEEN = 2;                            // frames a push or press is held at least
const STALE_MS = 1500, HMI_PRESS_MS = 500;

class Controls {
    /** opts: { log, press(): 'cross'|'circle'|..., turnR(): 'circle'|..., turnL(): 'start'|..., now() } (a button's name: BY_NAME) */
    constructor(opts) {
        this.o = opts || {}; this.log = this.o.log || console;
        this.now = this.o.now || Date.now;
        this.live = false;              // controller data arriving
        this.pos = null;                // knob counter
        this.dir = 0;                   // the D-pad button the push holds
        this.pressed = false;
        this.dirSeen = 0; this.dirFrames = 0; this.pressFrames = 0;   // a push / press just begun: held for these frames at least
        this.msgT = 0; this.same = 0; this.lastMsg = '';
        this.cyclic = false;            // the car repeats unchanged messages (then a lost release is timed out)
        this.hmiPressT = -1e9;          // a press the HMI saw too (no controller gate)
        this.enabled = false;
        this.navOn = false;             // the tabs are steered (navigate)
        this.held = false;              // the press was down when the game started: not the game's yet
        this.extHeld = 0;               // the same for the other pad's buttons
        this.logged = 0;
        this.ext = 0;
        this.own = 0;                   // what the controller and the taps hold, as of the last frame
        this.tap = new Map();           // button -> { hold, gap, wait }
        TAPPED.forEach((b) => this.tap.set(b, { hold: 0, gap: 0, wait: 0 }));
        this.flash = new Map();         // bar button -> when it was tapped (for the picture of it)
    }

    _map(which, dflt) { const v = this.o[which] && this.o[which](); return BY_NAME[v] != null ? BY_NAME[v] : BY_NAME[dflt]; }
    _nav(ev) { if (this.navOn && !this.enabled && this.o.nav) { try { this.o.nav(ev); } catch (e) { this.log.error('controls: nav', e); } } }
    /** the tabs are on screen (no game runs): the controller and the buttons steer them */
    navigate(on) { this.navOn = !!on; }

    /* ---------- controller ---------- */
    /** v: the controller's state; gated: it came from the renderer (the HMI did not get it) */
    raw(v, gated) {
        if (!v) return;
        const key = JSON.stringify(v);
        if (this.logged < 40 && key !== this.lastMsg) { this.logged++; this.log.info('controller ' + key); }
        const t = this.now();
        if (key === this.lastMsg) { if (++this.same >= 5 && !this.cyclic) { this.cyclic = true; this.log.info('controller: sent cyclically'); } } else this.same = 0;
        this.lastMsg = key; this.msgT = t;
        const pushBtn = num(v.frontRotaryEncoderPushButton, PUSH), defl = num(v.frontRotaryEncoderDeflection, DEFL), pos = v.frontRotaryEncoderOperation;
        // no controller behind it (the VM): everything SIGNAL_UNGUELTIG, counter 65535
        if (pushBtn === 15 && defl === 15) return;
        if (!this.live) { this.live = true; this.log.info('controller: live (push, press and turn drive the pad)'); }
        // knob: a counter, wrapping at 16 bits; big jumps (a reset) are skipped
        if (typeof pos === 'number') {
            if (this.pos !== null) {
                const d = ((pos - this.pos + 32768) & 0xffff) - 32768;
                if (d && Math.abs(d) <= 64) { if (this.enabled) this.taps(this._map(d > 0 ? 'turnR' : 'turnL', d > 0 ? 'circle' : 'start'), Math.abs(d)); else this._nav({ turn: d }); }
            }
            this.pos = pos;
        }
        const dir = DIR[defl] || 0;
        // (what is held is noted before the tabs hear of it: a press there can start a game, which asks)
        const p = pushBtn === 1 || pushBtn === 2, pushed = dir && dir !== this.dir, pressed = p && !this.pressed;
        this.dir = dir;
        this.pressed = p;
        if (!p) this.held = false;
        if (pressed && !gated) this.hmiPressT = t;
        if (pushed) { if (this.enabled) { this.dirSeen = dir; this.dirFrames = SEEN; } else this._nav({ push: PUSHED[dir] }); }
        if (pressed) { if (this.enabled) this.pressFrames = SEEN; else this._nav({ press: true }); }
    }

    /* ---------- the screen's buttons ---------- */
    /** an HMI bar button was pressed: a tap on the touchscreen (or the HMI acting on the knob's press) */
    bar(name) {
        const b = BAR[name];
        if (!b || !(this.enabled || this.navOn)) return false;
        // without the controller gate the knob's press reaches the HMI as well, which presses the
        // bar button its focus is on: that press is already the game's here
        if (this.now() - this.hmiPressT < HMI_PRESS_MS) return false;
        this.flash.set(name, this.now());
        if (this.enabled) this.taps(b, 1); else this._nav(BAR_NAV[name]);
        return true;
    }
    /** 0..1: how lit a bar button's picture is (it fades after a tap) */
    lit(name) { const t = this.flash.get(name); return t == null ? 0 : Math.max(0, 1 - (this.now() - t) / 250); }

    /* ---------- the pad ---------- */
    taps(b, n) {
        const s = this.tap.get(b);
        if (s) s.wait = Math.min(QUEUE, s.wait + n);
    }
    /** buttons of another pad, OR-ed in (0: none) */
    setExternal(mask) { this.ext = mask | 0; this.extHeld &= this.ext; }

    /** The pad as it is now, between two frames: the other pad's buttons as they are, the controller's and the taps as of the last frame. */
    peek() {
        if (!this.enabled) return 0;
        let m = this.own | (this.ext & ~this.extHeld);
        // (a PlayStation pad cannot give left + right or up + down: some games misbehave on it)
        if ((m & BTN.LEFT) && (m & BTN.RIGHT)) m &= ~(BTN.LEFT | BTN.RIGHT);
        if ((m & BTN.UP) && (m & BTN.DOWN)) m &= ~(BTN.UP | BTN.DOWN);
        return m;
    }

    /** The pad for the next frame of the game (call once per frame: the taps count frames). */
    mask() {
        if (!this.enabled) return 0;
        let m = 0;
        if (this.live) {
            // a release lost on the way (UDP) is timed out when the car repeats its messages
            const stale = this.cyclic && this.now() - this.msgT > STALE_MS;
            if (!stale) {
                m |= this.dir || (this.dirFrames > 0 ? this.dirSeen : 0);
                if ((this.pressed && !this.held) || this.pressFrames > 0) m |= this._map('press', 'cross');
            }
            if (this.dirFrames > 0) this.dirFrames--;
            if (this.pressFrames > 0) this.pressFrames--;
        }
        this.tap.forEach((s, b) => {
            if (s.hold > 0) { m |= b; if (--s.hold === 0) s.gap = GAP; } else if (s.gap > 0) s.gap--;
            else if (s.wait > 0) { s.wait--; s.hold = TAP - 1; m |= b; if (s.hold === 0) s.gap = GAP; }
        });
        this.own = m;
        return this.peek();
    }

    /** game running or not (stopped: everything is let go, waiting taps are dropped) */
    enable(on) {
        // from the tabs into a game: the press that chose it is still down
        if (on && !this.enabled && this.navOn) { this.held = this.pressed; this.extHeld = this.ext; }
        this.enabled = !!on;
        if (!on) { this.tap.forEach((s) => { s.hold = s.gap = s.wait = 0; }); this.dirFrames = this.pressFrames = 0; this.ext = 0; this.own = 0; }
    }
}

module.exports = { Controls, BAR, BAR_NAV, TAP, GAP, SEEN };
