'use strict';
/**
 * png.js - a PNG picture into pixels, and pixels into one: a game's cover (covers.js).
 *
 *   info(bytes)           what its header says: { w, h, depth, type, interlace, channels }, or null when it is no PNG
 *   decode(bytes, max)    a Promise of { w, h, px }: px its pixels as RGBA bytes, row after row.
 *                         max: { w, h, bytes }: the biggest picture and the biggest file taken
 *   encode(w, h, px)      the PNG of RGBA pixels (8 bits a channel)
 *
 * Read here: 8 and 16 bits a channel (grey, grey with alpha, RGB, RGBA) and a palette of 1, 2, 4 or 8 bits, which
 * is what cameras, browsers and picture collections write. Not read: an interlaced one.
 *
 * A PNG's pixels are packed as a zip's files are, and its header can lie about them in the same way: a few
 * kilobytes can unpack to gigabytes. So they are unpacked a slice at a time and given up on as soon as more
 * comes out than the header's width and height allow (unzip.js does the same for a zipped game): what is held
 * never exceeds that. An error that is the picture's fault has `png: true` and a message for whoever supplied it.
 *
 * Runs on the head unit's Node 8. (Its licence is the repository's it is in: the same file is in the NES, the SNES and the PS1 app.)
 */
const zlib = require('zlib');

const SIGN = [137, 80, 78, 71, 13, 10, 26, 10];
const CHANNELS = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };       // by colour type: grey, RGB, palette, grey + alpha, RGBA
const SLICE = 8192;                 // packed bytes handed to the unpacker at a time

function bad(message) { const e = new Error(message); e.png = true; return e; }

let table = null;
function crc32(b, from, to) {
    if (!table) { table = new Int32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; table[n] = c; } }
    let c = -1;
    for (let i = from; i < to; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
}

function info(b) {
    if (!b || b.length < 33) return null;
    for (let i = 0; i < 8; i++) if (b[i] !== SIGN[i]) return null;
    if (b.readUInt32BE(8) !== 13 || b.toString('latin1', 12, 16) !== 'IHDR') return null;
    const type = b[25], depth = b[24], channels = CHANNELS[type];
    const depths = type === 3 ? [1, 2, 4, 8] : type === 0 ? [1, 2, 4, 8, 16] : [8, 16];
    if (!channels || depths.indexOf(depth) < 0 || b[26] !== 0 || b[27] !== 0 || b[28] > 1) return null;
    const w = b.readUInt32BE(16), h = b.readUInt32BE(20);
    if (!(w > 0 && h > 0)) return null;
    return { w, h, depth, type, channels, interlace: b[28] };
}

/** the packed bytes unpacked: a Promise of exactly `size` bytes, or an error once more comes out, or less */
function unpack(data, size) {
    return new Promise((resolve, reject) => {
        const inflate = zlib.createInflate(), parts = [];
        let n = 0, at = 0, error = null, settled = false;
        const settle = (err, out) => { if (settled) return; settled = true; parts.length = 0; if (err) reject(err); else resolve(out); };
        inflate.on('data', (d) => {
            if (error) return;
            n += d.length;
            if (n > size) { error = bad('a damaged picture (more in it than it says)'); parts.length = 0; return; }
            parts.push(d);
        });
        inflate.on('error', () => settle(error || bad('a damaged picture')));
        inflate.on('end', () => { if (error) return settle(error); if (n !== size) return settle(bad('a damaged picture')); settle(null, Buffer.concat(parts, n)); });
        // (as in unzip.js: the unpacker is never closed while it works on a slice)
        const feed = () => {
            if (settled) return;
            if (error) { setImmediate(() => { try { inflate.close(); } catch (x) { /* closed */ } }); return settle(error); }
            if (at >= data.length) { inflate.end(); return; }
            const slice = data.slice(at, at + SLICE);
            at += slice.length;
            inflate.write(slice, feed);
        };
        feed();
    });
}

function decode(b, max) {
    const m = max || {};
    return Promise.resolve().then(() => {
        const head = info(b);
        if (!head) throw bad('not a PNG picture');
        if (m.bytes && b.length > m.bytes) throw bad('a picture file too big');
        if (head.interlace) throw bad('an interlaced PNG, which is not read here');
        if (head.w > (m.w || 4096) || head.h > (m.h || 4096)) throw bad('a picture of ' + head.w + ' x ' + head.h + ' pixels: too big');
        // its chunks: the palette, which of its colours are see-through, and the packed pixels in as many pieces as it likes
        const packed = [];
        let palette = null, clear = null, p = 8, ended = false;
        while (p + 12 <= b.length && !ended) {
            const len = b.readUInt32BE(p), name = b.toString('latin1', p + 4, p + 8), from = p + 8;
            if (len > b.length - from - 4) throw bad('a damaged picture');
            if (name === 'PLTE') palette = b.slice(from, from + len);
            else if (name === 'tRNS') clear = b.slice(from, from + len);
            else if (name === 'IDAT') packed.push(b.slice(from, from + len));
            else if (name === 'IEND') ended = true;
            p = from + len + 4;
        }
        if (!packed.length) throw bad('a damaged picture');
        if (head.type === 3 && !(palette && palette.length >= 3)) throw bad('a damaged picture (no palette)');
        const bits = head.channels * head.depth, row = Math.ceil(head.w * bits / 8), step = Math.max(1, bits >> 3);
        return unpack(Buffer.concat(packed), (row + 1) * head.h).then((raw) => {
            /* each line was written as the difference to its neighbours, one of five ways: undone in place */
            for (let y = 0; y < head.h; y++) {
                const at = y * (row + 1), kind = raw[at], line = at + 1, up = line - row - 1;
                if (kind > 4) throw bad('a damaged picture');
                for (let x = 0; x < row; x++) {
                    const a = x >= step ? raw[line + x - step] : 0, c = y ? raw[up + x] : 0, d = y && x >= step ? raw[up + x - step] : 0;
                    let add = 0;
                    if (kind === 1) add = a;
                    else if (kind === 2) add = c;
                    else if (kind === 3) add = (a + c) >> 1;
                    else if (kind === 4) { const q = a + c - d, qa = Math.abs(q - a), qc = Math.abs(q - c), qd = Math.abs(q - d); add = qa <= qc && qa <= qd ? a : qc <= qd ? c : d; }
                    if (add) raw[line + x] = (raw[line + x] + add) & 255;
                }
            }
            /* and its samples into red, green, blue and alpha, 8 bits each */
            const px = Buffer.alloc(head.w * head.h * 4), wide = head.depth === 16 ? 2 : 1, t = head.type;
            const top = (1 << head.depth) - 1;
            for (let y = 0; y < head.h; y++) {
                const line = y * (row + 1) + 1;
                for (let x = 0; x < head.w; x++) {
                    const o = (y * head.w + x) * 4;
                    if (t === 3 || (t === 0 && head.depth < 8)) {
                        const bit = x * head.depth, v = (raw[line + (bit >> 3)] >> (8 - head.depth - (bit & 7))) & top;
                        if (t === 3) {
                            if (v * 3 + 2 >= palette.length) throw bad('a damaged picture');
                            px[o] = palette[v * 3]; px[o + 1] = palette[v * 3 + 1]; px[o + 2] = palette[v * 3 + 2]; px[o + 3] = clear && v < clear.length ? clear[v] : 255;
                        } else { px[o] = px[o + 1] = px[o + 2] = Math.round(v * 255 / top); px[o + 3] = 255; }
                        continue;
                    }
                    const i = line + x * head.channels * wide;        // (of 16 bits the upper 8 are taken)
                    if (t === 0) { px[o] = px[o + 1] = px[o + 2] = raw[i]; px[o + 3] = 255; }
                    else if (t === 4) { px[o] = px[o + 1] = px[o + 2] = raw[i]; px[o + 3] = raw[i + wide]; }
                    else { px[o] = raw[i]; px[o + 1] = raw[i + wide]; px[o + 2] = raw[i + 2 * wide]; px[o + 3] = t === 6 ? raw[i + 3 * wide] : 255; }
                }
            }
            return { w: head.w, h: head.h, px };
        });
    });
}

function chunk(name, data) {
    const b = Buffer.alloc(12 + data.length);
    b.writeUInt32BE(data.length, 0);
    b.write(name, 4, 4, 'latin1');
    data.copy(b, 8);
    b.writeUInt32BE(crc32(b, 4, 8 + data.length), 8 + data.length);
    return b;
}

function encode(w, h, px) {
    const head = Buffer.alloc(13);
    head.writeUInt32BE(w, 0); head.writeUInt32BE(h, 4);
    head[8] = 8; head[9] = 6;                              // 8 bits a channel, RGBA; not interlaced
    // each line as the difference to the pixel on its left ("sub"), which packs a picture far better than as it is
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) {
        const to = y * (w * 4 + 1), from = y * w * 4;
        raw[to] = 1;
        for (let x = 0; x < w * 4; x++) raw[to + 1 + x] = (px[from + x] - (x >= 4 ? px[from + x - 4] : 0)) & 255;
    }
    return Buffer.concat([Buffer.from(SIGN), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

module.exports = { info, decode, encode, crc32 };
