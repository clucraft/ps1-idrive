'use strict';
/** disc.js - a PlayStation program file as a disc: the smallest disc image an emulator starts. Development and tests.
 *
 *   node tools/disc.js [program.exe] [out.cue]      (loader/games/Pad_Test.exe -> .cache/disc/Pad Disc.cue and .bin)
 *
 * What a game is on a head unit is a disc, not a program file, so the way a disc takes through the loader and the
 * emulator (the sheet, its track, the file system, the boot file) wants a disc to be tried with, and the project
 * may carry no game but its own. This makes one from Pad Test: an ISO 9660 file system with SYSTEM.CNF and the
 * program, written as a disc is read raw (2352 bytes a sector, mode 2 form 1). The sectors' checksums are left
 * empty, which no emulator minds, and there is no licence text of the console's maker in it, so a real console
 * (and an emulator with a real BIOS that checks for it) would not start it: the emulator's own BIOS does.
 *
 * Nothing this writes goes into the repository or a package: .cue and .bin are in .gitignore.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const SECTOR = 2352, DATA = 2048;
const bcd = (n) => ((n / 10 | 0) << 4) | (n % 10);
const both32 = (b, at, v) => { b.writeUInt32LE(v, at); b.writeUInt32BE(v, at + 4); };
const both16 = (b, at, v) => { b.writeUInt16LE(v, at); b.writeUInt16BE(v, at + 2); };
const padded = (s, n) => Buffer.from((s + ' '.repeat(n)).slice(0, n), 'latin1');

/** one entry of a directory: a file (or the directory itself: name '\0', or its parent: '\1') */
function entry(name, lba, size, isDir) {
    const n = Buffer.from(name, 'latin1'), len = 33 + n.length + (n.length % 2 ? 0 : 1);
    const b = Buffer.alloc(len);
    b[0] = len;
    both32(b, 2, lba);
    both32(b, 10, size);
    b[18] = 100; b[19] = 1; b[20] = 1;            // 2000-01-01, 00:00:00
    b[25] = isDir ? 2 : 0;
    both16(b, 28, 1);
    b[32] = n.length;
    n.copy(b, 33);
    return b;
}

/**
 * The disc: `exe` (a PS-X EXE file, a whole number of 2048 bytes) under `name` ("PADTEST.EXE"), as raw sectors.
 * `label` is the volume's name.
 */
function discOf(exe, name, label) {
    if (exe.length < 4096 || exe.length % DATA || exe.slice(0, 8).toString('latin1') !== 'PS-X EXE') throw new Error('not a PlayStation program file of whole sectors');
    name = String(name || 'PADTEST.EXE').toUpperCase();
    if (!/^[A-Z0-9_]{1,8}\.[A-Z0-9_]{1,3}$/.test(name)) throw new Error('a name a disc can carry: eight characters, a dot, three');
    const cnf = Buffer.from('BOOT = cdrom:\\' + name + ';1\r\nTCB = 4\r\nEVENT = 10\r\nSTACK = 801fff00\r\n', 'latin1');
    const ROOT_DIR = 20, CNF = 22, EXE = 23, exeSectors = exe.length / DATA, AFTER = 150;
    const total = EXE + exeSectors + AFTER;
    const data = Buffer.alloc(total * DATA);
    const at = (lba) => lba * DATA;

    // the volume's description (sector 16), and the mark that no more follow (17)
    const pvd = data.slice(at(16), at(17));
    pvd[0] = 1; pvd.write('CD001', 1, 'latin1'); pvd[6] = 1;
    padded('PLAYSTATION', 32).copy(pvd, 8);
    padded(String(label || 'PADTEST').toUpperCase(), 32).copy(pvd, 40);
    both32(pvd, 80, total);
    both16(pvd, 120, 1);
    both16(pvd, 124, 1);
    both16(pvd, 128, DATA);
    both32(pvd, 132, 10);                         // the path table's size: the root alone
    pvd.writeUInt32LE(18, 140);
    pvd.writeUInt32BE(19, 148);
    entry('\0', ROOT_DIR, DATA, true).copy(pvd, 156);
    padded('', 128 * 3 + 37 * 3).copy(pvd, 190);  // the volume set's, publisher's, preparer's and files' names
    ['0000000000000000', '0000000000000000', '0000000000000000', '0000000000000000'].forEach((d, i) => Buffer.from(d + '\0', 'latin1').copy(pvd, 813 + i * 17));
    pvd[881] = 1;
    const end = data.slice(at(17), at(18));
    end[0] = 255; end.write('CD001', 1, 'latin1'); end[6] = 1;

    // the path tables (18 little endian, 19 big endian): the root directory and nothing else
    const lpath = data.slice(at(18), at(19)), mpath = data.slice(at(19), at(20));
    lpath[0] = 1; lpath.writeUInt32LE(ROOT_DIR, 2); lpath.writeUInt16LE(1, 6);
    mpath[0] = 1; mpath.writeUInt32BE(ROOT_DIR, 2); mpath.writeUInt16BE(1, 6);

    // the root directory (20; 21 stays empty): itself, its parent, and the two files in the order of their names
    let o = at(ROOT_DIR);
    [entry('\0', ROOT_DIR, DATA, true), entry('\x01', ROOT_DIR, DATA, true)]
        .concat([[name + ';1', EXE, exe.length], ['SYSTEM.CNF;1', CNF, cnf.length]].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map((f) => entry(f[0], f[1], f[2], false)))
        .forEach((e) => { e.copy(data, o); o += e.length; });
    cnf.copy(data, at(CNF));
    exe.copy(data, at(EXE));

    // each 2048 bytes as the drive gives a sector raw: the mark, where it is (minute, second, frame), mode 2, form 1
    const raw = Buffer.alloc(total * SECTOR);
    for (let lba = 0; lba < total; lba++) {
        const s = lba * SECTOR, t = lba + 150;
        raw[s] = 0; raw.fill(0xff, s + 1, s + 11); raw[s + 11] = 0;
        raw[s + 12] = bcd(t / 4500 | 0); raw[s + 13] = bcd((t / 75 | 0) % 60); raw[s + 14] = bcd(t % 75); raw[s + 15] = 2;
        const last = lba === CNF || lba === EXE + exeSectors - 1 || lba === ROOT_DIR + 1;
        raw[s + 18] = raw[s + 22] = last ? 0x89 : 0x08;      // data (and: the last sector of a file)
        data.copy(raw, s + 24, at(lba), at(lba + 1));
    }
    return raw;
}

/** the sheet for a disc image of one data track */
const sheet = (bin) => 'FILE "' + bin + '" BINARY\r\n  TRACK 01 MODE2/2352\r\n    INDEX 01 00:00:00\r\n';

/** writes <folder>/<name>.cue and <name>.bin; returns the sheet's path */
function write(folder, name, exe) {
    const mkdirs = (d) => { if (!fs.existsSync(d)) { mkdirs(path.dirname(d)); fs.mkdirSync(d); } };   // (Node 8 has no "recursive")
    mkdirs(folder);
    fs.writeFileSync(path.join(folder, name + '.bin'), discOf(exe));
    fs.writeFileSync(path.join(folder, name + '.cue'), sheet(name + '.bin'));
    return path.join(folder, name + '.cue');
}

module.exports = { discOf, sheet, write };

if (require.main === module) {
    const exe = path.resolve(process.argv[2] || path.join(ROOT, 'loader', 'games', 'Pad_Test.exe'));
    const out = path.resolve(process.argv[3] || path.join(ROOT, '.cache', 'disc', 'Pad Disc.cue'));
    const cue = write(path.dirname(out), path.basename(out).replace(/\.cue$/i, ''), fs.readFileSync(exe));
    console.log('disc: ' + path.relative(ROOT, cue) + ' and its .bin (' + fs.statSync(cue.replace(/\.cue$/, '.bin')).size + ' bytes) from ' + path.relative(ROOT, exe));
}
