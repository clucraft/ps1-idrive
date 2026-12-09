'use strict';
/** chd.js - a disc image as a compressed .chd (version 5), for trying the emulator's CHD reader. Development and tests.
 *
 *   node tools/chd.js [disc.bin] [out.chd]      (.cache/disc/Pad Disc.bin -> .cache/disc/Pad Disc.chd; tools/disc.js makes the .bin)
 *
 * Most PlayStation games are kept as .chd files, and the project may carry none, so this makes one from the test
 * disc: one data track of raw sectors (2352 bytes each), in hunks of eight sectors, each hunk compressed with the
 * "cdzl" codec (zlib for the sectors and for the empty subcode), with the compressed map and the track's description
 * a CHD of a CD has. What chdman writes differs in two ways that do not matter to a reader: chdman picks the best of
 * several codecs for each hunk (this uses one), and it fills in the SHA-1 sums of the whole image (these are left empty;
 * every hunk's own checksum is there, and the reader checks it).
 *
 * chdOf's `opts.pack` swaps the sectors' compressor (with `opts.codec`, the codec's four letters): that is how the
 * LZMA codec ("cdlz") was tried by hand, with Python's lzma for the packing.
 *
 * Nothing this writes goes into the repository or a package: .chd is in .gitignore.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const SECTOR = 2352, SUB = 96, FRAME = SECTOR + SUB, PER_HUNK = 8, HUNK = FRAME * PER_HUNK;

/** the checksum a CHD keeps of each hunk and of its map: CRC-16, polynomial 0x1021, from 0xffff */
function crc16(b) {
    let c = 0xffff;
    for (let i = 0; i < b.length; i++) {
        c ^= b[i] << 8;
        for (let k = 0; k < 8; k++) c = c & 0x8000 ? ((c << 1) ^ 0x1021) & 0xffff : (c << 1) & 0xffff;
    }
    return c;
}

/** bits written first bit first, as the map is read */
function bits() {
    const out = [];
    let cur = 0, n = 0;
    return {
        put(v, count) { for (let i = count - 1; i >= 0; i--) { cur = (cur << 1) | ((v >>> i) & 1); if (++n === 8) { out.push(cur); cur = 0; n = 0; } } },
        end() { if (n) out.push(cur << (8 - n)); return Buffer.from(out); }
    };
}

const be48 = (b, at, v) => { b.writeUInt16BE(Math.floor(v / 4294967296), at); b.writeUInt32BE(v >>> 0, at + 2); };
const be64 = (b, at, v) => { b.writeUInt32BE(Math.floor(v / 4294967296), at); b.writeUInt32BE(v >>> 0, at + 4); };

/**
 * The .chd of a disc of one data track: `raw` is its sectors as they are read raw (2352 bytes each).
 * opts: { codec: 'cdzl', pack: (sectors of a hunk) => those bytes compressed for that codec }
 */
function chdOf(raw, opts) {
    const o = opts || {};
    if (!raw.length || raw.length % SECTOR) throw new Error('not a whole number of raw sectors');
    const codec = o.codec || 'cdzl', pack = o.pack || ((b) => zlib.deflateRawSync(b, { level: 9 }));
    const frames = raw.length / SECTOR, padded = Math.ceil(frames / 4) * 4;       // a track is filled up to four frames
    const logical = padded * FRAME, hunks = Math.ceil(logical / HUNK);

    // every hunk: the sectors and their (empty) subcode as the reader gives them back, and the same compressed
    const packed = [], sums = [];
    for (let h = 0; h < hunks; h++) {
        const sectors = Buffer.alloc(PER_HUNK * SECTOR), whole = Buffer.alloc(HUNK);
        raw.copy(sectors, 0, h * PER_HUNK * SECTOR, Math.min(raw.length, (h + 1) * PER_HUNK * SECTOR));
        for (let f = 0; f < PER_HUNK; f++) sectors.copy(whole, f * FRAME, f * SECTOR, (f + 1) * SECTOR);
        const base = pack(sectors), sub = zlib.deflateRawSync(Buffer.alloc(PER_HUNK * SUB), { level: 9 });
        if (base.length > 0xffff) throw new Error('a hunk that does not get smaller');
        // which sectors had their error correction taken out (none: one bit a sector), the sectors' length, both parts
        const head = Buffer.alloc(Math.ceil(PER_HUNK / 8) + 2);
        head.writeUInt16BE(base.length, head.length - 2);
        packed.push(Buffer.concat([head, base, sub]));
        sums.push(crc16(whole));
    }

    // the track's description
    const text = Buffer.from('TRACK:1 TYPE:MODE2_RAW SUBTYPE:NONE FRAMES:' + frames + ' PREGAP:0 PGTYPE:MODE1 PGSUB:NONE POSTGAP:0\0', 'latin1');
    const meta = Buffer.alloc(16 + text.length);
    meta.write('CHT2', 0, 'latin1');
    meta.writeUInt32BE((1 << 24) | text.length, 4);                              // (1: it counts for the image's sum)
    text.copy(meta, 16);

    // the map: what each hunk is compressed with (a code of four bits each: the first codec), then its length and checksum
    const LENGTH_BITS = 16, w = bits();
    for (let i = 0; i < 16; i++) w.put(4, 4);
    for (let h = 0; h < hunks; h++) w.put(0, 4);
    packed.forEach((p, h) => { w.put(p.length, LENGTH_BITS); w.put(sums[h], 16); });
    const mapBits = w.end();
    const HEADER = 124, mapAt = HEADER, metaAt = mapAt + 16 + mapBits.length, dataAt = metaAt + meta.length;
    // (the map's own checksum is of the map as the reader unpacks it: 12 bytes a hunk)
    const plain = Buffer.alloc(hunks * 12);
    let at = dataAt;
    packed.forEach((p, h) => {
        plain[h * 12] = 0;
        plain.writeUIntBE(p.length, h * 12 + 1, 3);
        be48(plain, h * 12 + 4, at);
        plain.writeUInt16BE(sums[h], h * 12 + 10);
        at += p.length;
    });
    const mapHead = Buffer.alloc(16);
    mapHead.writeUInt32BE(mapBits.length, 0);
    be48(mapHead, 4, dataAt);
    mapHead.writeUInt16BE(crc16(plain), 10);
    mapHead[12] = LENGTH_BITS;

    const head = Buffer.alloc(HEADER);
    head.write('MComprHD', 0, 'latin1');
    head.writeUInt32BE(HEADER, 8);
    head.writeUInt32BE(5, 12);
    head.write(codec, 16, 'latin1');
    be64(head, 32, logical);
    be64(head, 40, mapAt);
    be64(head, 48, metaAt);
    head.writeUInt32BE(HUNK, 56);
    head.writeUInt32BE(FRAME, 60);
    return Buffer.concat([head, mapHead, mapBits, meta].concat(packed));
}

module.exports = { chdOf, crc16, SECTOR, PER_HUNK };

if (require.main === module) {
    const bin = path.resolve(process.argv[2] || path.join(ROOT, '.cache', 'disc', 'Pad Disc.bin'));
    const out = path.resolve(process.argv[3] || bin.replace(/\.[^.]+$/, '') + '.chd');
    const raw = fs.readFileSync(bin), chd = chdOf(raw);
    fs.writeFileSync(out, chd);
    console.log('chd: ' + path.relative(ROOT, out) + ' (' + chd.length + ' bytes, from ' + raw.length + ')');
}
