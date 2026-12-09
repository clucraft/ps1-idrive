'use strict';
/** corelink.js - the packets between the app and the emulator (ps1-core), see core/ps1_core.c.
 *
 * A packet is one byte of type, four bytes of length (little endian), then that many bytes. The emulator's pictures
 * are by far the largest thing that arrives, 60 times a second, so they are put together with one copy and no new
 * memory: two buffers per picture size, one being filled and one finished. The finished one stays as it is until
 * the picture after the next has begun to arrive - long enough for whoever is told about it to hand it on.
 */
const MAX = 8 + 1024 * 512 * 4;

/** one packet, ready to write */
function packet(type, payload) {
    const n = payload ? payload.length : 0;
    const b = Buffer.allocUnsafe(5 + n);
    b[0] = type.charCodeAt(0);
    b.writeUInt32LE(n, 1);
    if (n) payload.copy(b, 5);
    return b;
}
const byte = (type, v) => packet(type, Buffer.from([v & 255]));
const text = (type, s) => packet(type, Buffer.from(String(s), 'utf8'));

/** a gamepad: port 0 or 1, kind 0 none / 1 digital / 2 DualShock, buttons in the emulator's bit order
 *  (PAD below), sticks -32768..32767 */
function pad(port, kind, buttons, lx, ly, rx, ry) {
    const b = Buffer.allocUnsafe(17);
    b[0] = 0x50;
    b.writeUInt32LE(12, 1);
    b[5] = port;
    b[6] = kind;
    b.writeUInt16LE(buttons & 0xffff, 7);
    b.writeInt16LE(lx | 0, 9);
    b.writeInt16LE(ly | 0, 11);
    b.writeInt16LE(rx | 0, 13);
    b.writeInt16LE(ry | 0, 15);
    return b;
}

/** the emulator's bit for each PlayStation button */
const PAD = {
    CROSS: 1 << 0, SQUARE: 1 << 1, SELECT: 1 << 2, START: 1 << 3, UP: 1 << 4, DOWN: 1 << 5, LEFT: 1 << 6, RIGHT: 1 << 7,
    CIRCLE: 1 << 8, TRIANGLE: 1 << 9, L1: 1 << 10, R1: 1 << 11, L2: 1 << 12, R2: 1 << 13, L3: 1 << 14, R3: 1 << 15,
};

/** Takes what arrives, in pieces of any size, and calls on(type, payload) for every whole packet.
 *  type is one letter. For 'f' the payload is one of the two picture buffers (see above); for the others it is new.
 *  A packet that cannot be ours calls bad(reason) once and everything after it is thrown away. */
function Reader(on, bad) {
    this.on = on;
    this.bad = bad || function () {};
    this.head = Buffer.alloc(5);
    this.hn = 0;
    this.buf = null;
    this.got = 0;
    this.type = '';
    this.dead = false;
    this.pics = {};                                     // length -> [buffer, buffer, which]
}
Reader.prototype._pic = function (len) {
    let p = this.pics[len];
    if (!p) {
        const keys = Object.keys(this.pics);
        if (keys.length >= 4) delete this.pics[keys[0]];  // a game uses a handful of picture sizes; keep the last few
        p = this.pics[len] = [Buffer.allocUnsafe(len), Buffer.allocUnsafe(len), 0];
    }
    p[2] ^= 1;
    return p[p[2]];
};
Reader.prototype.push = function (chunk) {
    let at = 0;
    const n = chunk.length;
    while (at < n && !this.dead) {
        if (!this.buf) {
            const take = Math.min(5 - this.hn, n - at);
            chunk.copy(this.head, this.hn, at, at + take);
            this.hn += take;
            at += take;
            if (this.hn < 5) break;
            this.hn = 0;
            this.type = String.fromCharCode(this.head[0]);
            const len = this.head.readUInt32LE(1);
            if (len > MAX || this.head[0] < 0x41 || this.head[0] > 0x7a) {
                this.dead = true;
                this.bad('a packet "' + this.head[0] + '" of ' + len + ' bytes');
                return;
            }
            if (len === 0) { this.on(this.type, Buffer.alloc(0)); continue; }
            this.buf = this.type === 'f' ? this._pic(len) : Buffer.allocUnsafe(len);
            this.got = 0;
        } else {
            const take = Math.min(this.buf.length - this.got, n - at);
            chunk.copy(this.buf, this.got, at, at + take);
            this.got += take;
            at += take;
            if (this.got === this.buf.length) {
                const b = this.buf;
                this.buf = null;
                this.on(this.type, b);
            }
        }
    }
};

/** the JSON a packet carries, or null */
function json(payload) {
    try { return JSON.parse(payload.toString('utf8')); } catch (e) { return null; }
}

module.exports = { packet, byte, text, pad, PAD, Reader, json, MAX };
