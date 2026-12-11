'use strict';
/**
 * pad.js - a USB gamepad for the PS1 app.
 *
 * The head unit's kernel has no driver for one (no HID, no evdev, no joystick driver): a pad that is plugged
 * in is listed on the USB bus, and that is all. So its packets are read here, through usbfs: ps1-usbpipe, a small
 * program beside this file (src/ps1-usbpipe/main.go), hands them over as lines of hex and takes lines of hex for
 * the pad. What the packets mean is known here, where it can be tested without a pad.
 *
 * Pads known: Xbox One and Xbox Series pads on a cable, and other makes' pads that speak their protocol
 * ("GIP": an interface of class ff, subclass 47, protocol d0). The packets that switch such a pad on and the
 * layout of its input report are the Linux kernel's (drivers/input/joystick/xpad.c).
 * And the PlayStation 5's pad on a cable (DualSense, DualSense Edge): a HID device that tells its buttons unasked.
 * Its report's layout is the kernel's too (drivers/hid/hid-playstation.c). It is told here in the Xbox pad's
 * terms, by position: Cross is A, Circle B, Square X, Triangle Y, L1 and R1 are L and R, Options is START,
 * Create is SELECT, the PS button is GUIDE.
 *
 *   find()             the pads plugged in: [{ kind, node, iface, epIn, epOut, packet, vid, pid, name }]
 *   open(dev, opts)    reads one: opts.onButtons(bits) whenever they change, opts.onState(state) whenever
 *                      anything the pad tells does, opts.onClose(why, unplugged) when it ends by itself;
 *                      -> { close() }
 *   PAD                the bits: UP DOWN LEFT RIGHT A B X Y START SELECT L R, as the Xbox pad names its buttons
 *                      (START its Menu button, SELECT its View button; the left stick counts as the D-pad too)
 *   PAD_FULL           those, and LS, RS (the sticks pressed in) and GUIDE (the Xbox button): what onButtons
 *                      tells and what goes over the loader's socket. An PS1 pad has none of the three, so they
 *                      are free to be the app's way out of a game.
 *   state              the whole pad, for a program that wants more than the PS1 app does (nothing of this
 *                      goes over the loader's socket):
 *                        { buttons, lt, rt, lx, ly, rx, ry }
 *                      buttons: PAD_FULL's bits, which are PAD's and LS, RS for the sticks pressed in; the
 *                               D-pad as it is pressed, with no stick counted into it
 *                      lt, rt:  the triggers, 0 to TRIGGER_MAX (1023)
 *                      lx, ly, rx, ry: the sticks, -32768 to 32767; right and up are the greater numbers
 *                      Seen from a real Xbox One S pad (the NES project's readings): the buttons, the D-pad,
 *                      both sticks and the right trigger. The left trigger, the sticks pressed in and the Xbox
 *                      button's report are where the kernel driver has them, and have not been seen from a pad.
 *
 * Part of the PS1 game loader (ps1-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const { spawn } = require('child_process');

const SYS_USB = '/sys/bus/usb/devices';
const DEV_USB = '/dev/bus/usb';
/** (app/pad.js has the same: this is what goes over the loader's socket) */
const PAD = { UP: 1, DOWN: 2, LEFT: 4, RIGHT: 8, A: 0x10, B: 0x20, X: 0x40, Y: 0x80, START: 0x100, SELECT: 0x200, L: 0x400, R: 0x800 };
/** those, the two sticks pressed in, and the Xbox button (app/pad.js has the same) */
const PAD_FULL = Object.assign({}, PAD, { LS: 0x1000, RS: 0x2000, GUIDE: 0x4000 });
const STICK = 16000;                // of 32767: the left stick this far out is a direction
const TRIGGER_MAX = 1023;           // a trigger pulled all the way
const REANNOUNCE_MS = 1000;         // a pad that says hello again after this was not switched on: once more
const FIELDS = ['buttons', 'lt', 'rt', 'lx', 'ly', 'rx', 'ry'];
/** a pad with nothing held and its sticks in the middle */
const rest = () => ({ buttons: 0, lt: 0, rt: 0, lx: 0, ly: 0, rx: 0, ry: 0 });

/* ---------- the Xbox pads' protocol ---------- */
const GIP = { ACK: 0x01, ANNOUNCE: 0x02, KEY: 0x07, INPUT: 0x20, OPT_ACK: 0x10, OPT_INTERNAL: 0x20 };
const HORI_ACK = [0x01, 0x20, 0x00, 0x09, 0x00, 0x04, 0x20, 0x3a, 0x00, 0x00, 0x00, 0x80, 0x00];
const RUMBLE_ON = [0x09, 0x00, 0x00, 0x09, 0x00, 0x0f, 0x00, 0x00, 0x1d, 0x1d, 0xff, 0x00, 0x00];
const RUMBLE_OFF = [0x09, 0x00, 0x00, 0x09, 0x00, 0x0f, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
/**
 * What switches a pad on: [vendor, product, packet], in the kernel's order (xpad.c, xboxone_init_packets);
 * vendor and product 0 is every pad. Byte 2 of each is a count, filled in when it is sent.
 */
const GIP_INIT = [
    [0x0e6f, 0x0165, HORI_ACK],
    [0x0f0d, 0x0067, HORI_ACK],
    [0, 0, [0x05, 0x20, 0x00, 0x01, 0x00]],                       // power on
    [0x045e, 0x02ea, [0x05, 0x20, 0x00, 0x0f, 0x06]],             // Xbox One S: it may have been on Bluetooth last
    [0x045e, 0x0b00, [0x05, 0x20, 0x00, 0x0f, 0x06]],
    [0x045e, 0x0b00, [0x4d, 0x10, 0x01, 0x02, 0x07, 0x00]],
    [0, 0, [0x0a, 0x20, 0x00, 0x03, 0x00, 0x01, 0x14]],           // its light on: some pads report nothing before
    [0, 0, [0x06, 0x20, 0x00, 0x02, 0x01, 0x00]],                 // "authenticated": the same
    [0x24c6, 0x541a, RUMBLE_ON], [0x24c6, 0x542a, RUMBLE_ON], [0x24c6, 0x543a, RUMBLE_ON],
    [0x24c6, 0x541a, RUMBLE_OFF], [0x24c6, 0x542a, RUMBLE_OFF], [0x24c6, 0x543a, RUMBLE_OFF],
];

/**
 * Everything an Xbox pad's input report tells (xpad.c, xpadone_process_packet): the state, as the top of this
 * file has it. A report too short for a field leaves it 0.
 */
function gipState(d) {
    const s = rest();
    if (d[4] & 0x04) s.buttons |= PAD.START;
    if (d[4] & 0x08) s.buttons |= PAD.SELECT;
    if (d[4] & 0x10) s.buttons |= PAD.A;
    if (d[4] & 0x20) s.buttons |= PAD.B;
    if (d[4] & 0x40) s.buttons |= PAD.X;
    if (d[4] & 0x80) s.buttons |= PAD.Y;
    if (d[5] & 0x01) s.buttons |= PAD.UP;
    if (d[5] & 0x02) s.buttons |= PAD.DOWN;
    if (d[5] & 0x04) s.buttons |= PAD.LEFT;
    if (d[5] & 0x08) s.buttons |= PAD.RIGHT;
    if (d[5] & 0x10) s.buttons |= PAD.L;
    if (d[5] & 0x20) s.buttons |= PAD.R;
    if (d[5] & 0x40) s.buttons |= PAD_FULL.LS;
    if (d[5] & 0x80) s.buttons |= PAD_FULL.RS;
    if (d.length >= 10) { s.lt = Math.min(TRIGGER_MAX, d.readUInt16LE(6)); s.rt = Math.min(TRIGGER_MAX, d.readUInt16LE(8)); }
    if (d.length >= 14) { s.lx = d.readInt16LE(10); s.ly = d.readInt16LE(12); }      // up is the greater number
    if (d.length >= 18) { s.rx = d.readInt16LE(14); s.ry = d.readInt16LE(16); }      // the same
    return s;
}

class Gip {
    /** dev: { vid, pid }; now(): milliseconds (a test's clock) */
    constructor(dev, now) {
        this.vid = (dev && dev.vid) | 0; this.pid = (dev && dev.pid) | 0;
        this.now = now || Date.now;
        this.count = 0;
        this.startT = -1e9;
        this.held = 0;                  // the buttons of the last input report
        this.guide = 0;                 // the Xbox button, which has a report of its own
    }

    /** the packets that switch the pad on */
    start() {
        this.startT = this.now();
        return GIP_INIT.filter((p) => (!p[0] || p[0] === this.vid) && (!p[1] || p[1] === this.pid)).map((p) => {
            const b = Buffer.from(p[2]);
            b[2] = this.count++ & 0xff;
            return b;
        });
    }

    /**
     * one packet from the pad -> { buttons, state } when it tells them (buttons: PAD_FULL's bits, the left stick
     * counted as the D-pad; state: the whole pad), { send: [packets] } when it wants an answer
     */
    packet(d) {
        if (!d || d.length < 4) return {};
        if (d[0] === GIP.INPUT) {
            if (d.length < 6) return {};
            const s = gipState(d);
            let b = s.buttons;
            if (s.lx > STICK) b |= PAD.RIGHT; else if (s.lx < -STICK) b |= PAD.LEFT;
            if (s.ly > STICK) b |= PAD.UP; else if (s.ly < -STICK) b |= PAD.DOWN;
            this.held = b;
            return { buttons: b | this.guide, state: s };
        }
        if (d[0] === GIP.KEY) {
            // the Xbox button: held or not is bit 0 of byte 4 (xpad.c). An Xbox One S pad sends its report again
            // and again until it is acknowledged
            const r = {}, guide = d.length > 4 && (d[4] & 0x01) ? PAD_FULL.GUIDE : 0;
            if (guide !== this.guide) { this.guide = guide; r.buttons = this.held | guide; }
            if (d[1] === (GIP.OPT_ACK | GIP.OPT_INTERNAL)) r.send = [Buffer.from([GIP.ACK, GIP.OPT_INTERNAL, d[2], 0x09, 0x00, GIP.KEY, GIP.OPT_INTERNAL, 0x02, 0x00, 0x00, 0x00, 0x00, 0x00])];
            return r;
        }
        // hello: at the start every pad says it (it is being switched on already); later, a pad that started anew
        if (d[0] === GIP.ANNOUNCE && this.now() - this.startT > REANNOUNCE_MS) { this.held = this.guide = 0; return { buttons: 0, state: rest(), send: this.start() }; }
        return {};
    }
}

/* ---------- the PlayStation 5 pad (DualSense) on a cable ---------- */
/**
 * On a cable a DualSense is a HID device of four interfaces: three are its headset's (USB audio) and are left
 * alone, one (class 03) is its buttons. It tells them in report 1, 64 bytes, without anything being sent to it.
 * The layout is hid-playstation.c's struct dualsense_input_report, which begins at the report's second byte:
 *   1 2 3 4   the sticks: left x, y, right x, y; 0 to 255, left and up the lesser numbers
 *   5 6       the triggers L2 and R2, 0 to 255
 *   7         a count
 *   8         low half: the D-pad, 0 up and on clockwise to 7, 8 nothing; then Square, Cross, Circle, Triangle
 *   9         L1, R1, L2, R2 (as buttons), Create, Options, L3, R3
 *   10        the PS button, the touchpad pressed, the microphone's button
 * Not seen from a pad yet: this is the kernel's word for it. The DualSense Edge tells the same report.
 */
const SONY = 0x054c, DUALSENSE = [0x0ce6, 0x0df2];
const DS_REPORT = 0x01, DS_LENGTH = 11;
const DS_HAT = [PAD.UP, PAD.UP | PAD.RIGHT, PAD.RIGHT, PAD.DOWN | PAD.RIGHT, PAD.DOWN, PAD.DOWN | PAD.LEFT, PAD.LEFT, PAD.UP | PAD.LEFT];

/** everything a DualSense's report tells: the state, as the top of this file has it */
function dualSenseState(d) {
    const s = rest(), wide = (v) => v * 257 - 32768;       // 0 to 255 -> -32768 to 32767
    s.lx = wide(d[1]); s.ly = -1 - wide(d[2]);             // (up is the greater number in the state)
    s.rx = wide(d[3]); s.ry = -1 - wide(d[4]);
    s.lt = Math.round(d[5] * TRIGGER_MAX / 255); s.rt = Math.round(d[6] * TRIGGER_MAX / 255);
    s.buttons |= DS_HAT[d[8] & 0x0f] || 0;
    if (d[8] & 0x10) s.buttons |= PAD.X;                   // Square
    if (d[8] & 0x20) s.buttons |= PAD.A;                   // Cross
    if (d[8] & 0x40) s.buttons |= PAD.B;                   // Circle
    if (d[8] & 0x80) s.buttons |= PAD.Y;                   // Triangle
    if (d[9] & 0x01) s.buttons |= PAD.L;
    if (d[9] & 0x02) s.buttons |= PAD.R;
    if (d[9] & 0x10) s.buttons |= PAD.SELECT;              // Create
    if (d[9] & 0x20) s.buttons |= PAD.START;               // Options
    if (d[9] & 0x40) s.buttons |= PAD_FULL.LS;
    if (d[9] & 0x80) s.buttons |= PAD_FULL.RS;
    return s;
}

class DualSense {
    /** nothing switches it on */
    start() { return []; }

    /** one packet from the pad -> { buttons, state } (as Gip.packet has them), {} for anything but its report */
    packet(d) {
        if (!d || d.length < DS_LENGTH || d[0] !== DS_REPORT) return {};
        const s = dualSenseState(d);
        let b = s.buttons;
        if (s.lx > STICK) b |= PAD.RIGHT; else if (s.lx < -STICK) b |= PAD.LEFT;
        if (s.ly > STICK) b |= PAD.UP; else if (s.ly < -STICK) b |= PAD.DOWN;
        if (d[10] & 0x01) b |= PAD_FULL.GUIDE;             // the PS button
        return { buttons: b, state: s };
    }
}

/* ---------- the pads that are plugged in ---------- */
const disk = {
    list(dir) { try { return fs.readdirSync(dir); } catch (e) { return []; } },
    read(file) { try { return fs.readFileSync(file, 'utf8').trim(); } catch (e) { return null; } },
    has(file) { try { fs.lstatSync(file); return true; } catch (e) { return false; } },
};

/**
 * The pads on the USB bus, as sysfs lists them. opts: { sys, dev: the two folders, io: { list, read, has } in
 * place of the disk (a test) }. A pad a kernel driver has is left to that driver (a PC; never the head unit).
 */
function find(opts) {
    const o = opts || {}, sys = o.sys || SYS_USB, nodes = o.dev || DEV_USB, io = o.io || disk, out = [];
    const three = (n) => ('00' + n).slice(-3);
    io.list(sys).filter((n) => /^\d+-\d+(\.\d+)*:\d+\.\d+$/.test(n)).sort().forEach((n) => {
        const dir = sys + '/' + n, hex = (file) => { const v = io.read(file); return v === null ? NaN : parseInt(v, 16); };
        const usb = sys + '/' + n.split(':')[0], vid = hex(usb + '/idVendor') || 0, pid = hex(usb + '/idProduct') || 0;
        const cls = hex(dir + '/bInterfaceClass'), iface = hex(dir + '/bInterfaceNumber');
        let kind = null;
        // an Xbox pad's buttons are its first interface (its others are a headset's)...
        if (cls === 0xff && hex(dir + '/bInterfaceSubClass') === 0x47 && hex(dir + '/bInterfaceProtocol') === 0xd0 && iface === 0) kind = 'gip';
        // ...a DualSense's are its one HID interface (its others are a headset's too)
        else if (cls === 0x03 && vid === SONY && DUALSENSE.indexOf(pid) >= 0 && iface >= 0 && iface < 256) kind = 'dualsense';
        if (!kind) return;
        if (io.has(dir + '/driver')) return;
        let epIn = null, epOut = null;
        io.list(dir).filter((e) => /^ep_[0-9a-f]{2}$/.test(e)).sort().forEach((e) => {
            const addr = hex(dir + '/' + e + '/bEndpointAddress'), attr = hex(dir + '/' + e + '/bmAttributes');
            if (!(addr > 0) || (attr & 3) !== 3) return;          // interrupt endpoints
            const size = hex(dir + '/' + e + '/wMaxPacketSize') & 0x7ff;
            if (addr & 0x80) { if (!epIn) epIn = { addr, size }; } else if (!epOut) epOut = { addr, size };
        });
        if (!epIn || !epOut) return;
        const bus = parseInt(io.read(usb + '/busnum'), 10), num = parseInt(io.read(usb + '/devnum'), 10);
        if (!(bus > 0 && bus < 1000 && num > 0 && num < 1000)) return;
        out.push({
            kind, node: nodes + '/' + three(bus) + '/' + three(num), iface, epIn: epIn.addr, epOut: epOut.addr,
            packet: Math.min(1024, Math.max(8, epIn.size || 64)), vid, pid,
            name: String(io.read(usb + '/product') || '').replace(/[^\x20-\x7e]/g, '').trim().slice(0, 40) || 'Gamepad',
        });
    });
    return out;
}

/* ---------- reading one ---------- */
/**
 * opts: { pipe: [the ps1-usbpipe program, arguments before its own...], as: { uid, gid } to run it as, env,
 *         onButtons(bits), onState(state), onClose(why, unplugged), log(line) }
 */
function open(dev, opts) {
    const o = opts || {}, log = o.log || (() => {}), gip = dev.kind === 'dualsense' ? new DualSense() : new Gip(dev);
    const args = o.pipe.slice(1).concat([dev.node, String(dev.iface), dev.epIn.toString(16), dev.epOut.toString(16), String(dev.packet)]);
    let child = null, buttons = 0, state = rest(), text = '', errText = '', lastErr = '', over = false, said = 0;
    const end = (why, unplugged) => { if (over) return; over = true; if (o.onClose) o.onClose(why, !!unplugged); };
    try {
        child = spawn(o.pipe[0], args, Object.assign({ cwd: '/', env: o.env || { PATH: process.env.PATH || '/usr/bin:/bin' }, stdio: ['pipe', 'pipe', 'pipe'] }, o.as || {}));
    } catch (e) {
        setImmediate(() => end('its helper did not start: ' + (e.code || e.message)));
        return { close() { over = true; } };
    }
    const send = (packets) => packets.forEach((b) => { try { child.stdin.write(b.toString('hex') + '\n'); } catch (e) { /* it is going */ } });
    const stop = () => {
        try { child.stdin.end(); } catch (e) { /* gone */ }
        const t = setTimeout(() => { try { child.kill('SIGKILL'); } catch (e) { /* gone */ } }, 1000);
        child.on('exit', () => clearTimeout(t));
    };
    child.stdin.on('error', () => {});
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (s) => {
        if (over) return;
        text += s;
        for (let nl = text.indexOf('\n'); nl >= 0; nl = text.indexOf('\n')) {
            const line = text.slice(0, nl).trim();
            text = text.slice(nl + 1);
            if (!/^([0-9a-f]{2}){1,1024}$/.test(line)) continue;
            const r = gip.packet(Buffer.from(line, 'hex'));
            if (r.send) send(r.send);
            if (r.buttons !== undefined && r.buttons !== buttons) { buttons = r.buttons; if (o.onButtons) o.onButtons(buttons); }
            if (r.state && FIELDS.some((k) => r.state[k] !== state[k])) { state = r.state; if (o.onState) o.onState(state); }
        }
        if (text.length > 4096) { stop(); end('its helper sent no packets but ' + text.length + ' characters'); }
    });
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (s) => {
        errText = (errText + s).slice(-2048);
        for (let nl = errText.indexOf('\n'); nl >= 0; nl = errText.indexOf('\n')) {
            lastErr = errText.slice(0, nl).replace(/[^\x20-\x7e]/g, ' ').trim().slice(0, 200);
            errText = errText.slice(nl + 1);
            if (lastErr && said++ < 10) log(lastErr);
        }
    });
    child.on('error', (e) => end('its helper did not start: ' + (e.code || e.message)));
    // (when all it wrote is read: ps1-usbpipe ends with 1 when the pad is gone, and says on stderr what else ended it)
    child.on('close', (code, signal) => end(code === 1 ? 'unplugged' : 'its helper ended (' + (signal || code) + ')' + (lastErr ? ': ' + lastErr : ''), code === 1));
    send(gip.start());
    return { close() { if (over) return; over = true; stop(); } };
}

module.exports = { PAD, PAD_FULL, STICK, TRIGGER_MAX, Gip, DualSense, find, open };
