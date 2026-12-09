'use strict';
/**
 * unzip.js - takes files out of a .zip that lies on the disk, without ever holding one of them in memory.
 *
 * A PlayStation game zipped is hundreds of megabytes, so the page saves the .zip as it arrives and unpacks it
 * from there: the list at the zip's end says what is in it, how big and where (entries), and one file at a time
 * is streamed out through zlib (extract). Stored and deflated entries, with or without the zip64 fields; nothing
 * encrypted, and no other way of packing. A file's size is checked against what the list says; its checksum is
 * not (it would cost the head unit as much again as the unpacking).
 *
 * Part of the PS1 game loader (ps1-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const zlib = require('zlib');

const bad = (message) => { const e = new Error(message); e.zip = true; return e; };
const u64 = (b, o) => b.readUInt32LE(o) + b.readUInt32LE(o + 4) * 4294967296;

function readAt(fd, pos, len) {
    const b = Buffer.alloc(len);
    let got = 0;
    while (got < len) {
        const n = fs.readSync(fd, b, got, len - got, pos + got);
        if (n <= 0) break;
        got += n;
    }
    return got === len ? b : b.slice(0, got);
}

/** what is in the zip: [{ name, method, csize, size, offset, encrypted, dir }]. Throws (zip: true) when it is none. */
function entries(file) {
    const fd = fs.openSync(file, 'r');
    try {
        const size = fs.fstatSync(fd).size, tailLen = Math.min(size, 65557 + 20);
        const tail = readAt(fd, size - tailLen, tailLen);
        let at = -1;
        for (let i = tail.length - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50) { at = i; break; }
        if (at < 0) throw bad('not a zip file');
        let count = tail.readUInt16LE(at + 10), cdSize = tail.readUInt32LE(at + 12), cdOff = tail.readUInt32LE(at + 16);
        if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) {
            if (at < 20 || tail.readUInt32LE(at - 20) !== 0x07064b50) throw bad('a zip of a kind that is not read here');
            const e64 = readAt(fd, u64(tail, at - 20 + 8), 56);
            if (e64.length < 56 || e64.readUInt32LE(0) !== 0x06064b50) throw bad('a zip of a kind that is not read here');
            count = u64(e64, 32); cdSize = u64(e64, 40); cdOff = u64(e64, 48);
        }
        if (cdSize > 16 * 1024 * 1024 || count > 20000) throw bad('a zip with too much in it');
        const cd = readAt(fd, cdOff, cdSize), out = [];
        let p = 0;
        for (let i = 0; i < count; i++) {
            if (p + 46 > cd.length || cd.readUInt32LE(p) !== 0x02014b50) throw bad('the zip is damaged');
            const flags = cd.readUInt16LE(p + 8), nameLen = cd.readUInt16LE(p + 28), extraLen = cd.readUInt16LE(p + 30), commentLen = cd.readUInt16LE(p + 32);
            const e = { name: cd.slice(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1'), method: cd.readUInt16LE(p + 10),
                csize: cd.readUInt32LE(p + 20), size: cd.readUInt32LE(p + 24), offset: cd.readUInt32LE(p + 42), encrypted: !!(flags & 1) };
            // the zip64 field carries what did not fit, in this order
            for (let x = p + 46 + nameLen; x + 4 <= p + 46 + nameLen + extraLen;) {
                const id = cd.readUInt16LE(x), len = cd.readUInt16LE(x + 2);
                if (id === 1) {
                    let q = x + 4;
                    if (e.size === 0xffffffff && q + 8 <= x + 4 + len) { e.size = u64(cd, q); q += 8; }
                    if (e.csize === 0xffffffff && q + 8 <= x + 4 + len) { e.csize = u64(cd, q); q += 8; }
                    if (e.offset === 0xffffffff && q + 8 <= x + 4 + len) { e.offset = u64(cd, q); }
                }
                x += 4 + len;
            }
            e.dir = /\/$/.test(e.name);
            out.push(e);
            p += 46 + nameLen + extraLen + commentLen;
        }
        return out;
    } finally { fs.closeSync(fd); }
}

/**
 * One entry out of the zip into the file `dest` (made new; a file of that name is an error): a Promise of its size.
 * progress(bytes written so far) is called as it goes.
 */
function extract(file, entry, dest, progress) {
    return new Promise((resolve, reject) => {
        if (entry.encrypted) return reject(bad('the zip is locked with a password'));
        if (entry.method !== 0 && entry.method !== 8) return reject(bad('the zip is packed in a way that is not read here'));
        let fd = -1, head = null;
        try {
            fd = fs.openSync(file, 'r');
            head = readAt(fd, entry.offset, 30);
        } catch (e) { if (fd >= 0) fs.closeSync(fd); return reject(e); }
        fs.closeSync(fd);
        if (head.length < 30 || head.readUInt32LE(0) !== 0x04034b50) return reject(bad('the zip is damaged'));
        const start = entry.offset + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
        let written = 0, done = false, opened = false, whole = false;
        const out = fs.createWriteStream(dest, { flags: 'wx', mode: 0o644 });
        out.on('open', () => { opened = true; });
        // (what was written is taken away again once the file is closed, and only if it was this that made it)
        const fail = (e) => {
            if (done) return;
            done = true;
            let told = false;
            const end = () => { if (told) return; told = true; if (opened) { try { fs.unlinkSync(dest); } catch (e2) { /* gone */ } } reject(e); };
            out.once('close', end);
            out.destroy();
            setTimeout(end, 2000);
        };
        const finish = () => { if (done || !whole) return; done = true; resolve(written); };
        const count = (d) => { written += d.length; if (written > entry.size) return fail(bad('the zip is damaged')); if (progress) progress(written); };
        out.on('error', fail);
        out.on('finish', () => {
            if (done) return;
            if (written !== entry.size) return fail(bad('the zip is damaged'));
            // (it is whoever asked's once it is closed: a file still open cannot be renamed everywhere)
            whole = true;
            setTimeout(finish, 2000);
        });
        out.on('close', finish);
        if (!entry.csize) { out.end(); return; }
        const src = fs.createReadStream(file, { start, end: start + entry.csize - 1 });
        src.on('error', fail);
        if (entry.method === 0) { src.on('data', count); src.pipe(out); return; }
        const inflate = zlib.createInflateRaw();
        inflate.on('error', () => fail(bad('the zip is damaged')));
        inflate.on('data', count);
        src.pipe(inflate).pipe(out);
    });
}

module.exports = { entries, extract };
