'use strict';
/** build-padtest.js - padtest/padtest.c -> loader/games/Pad_Test.exe, the one game the project carries.
 *
 *   node tools/build-padtest.js          (npm run build:padtest)
 *   node tools/build-padtest.js --check  build it again and say whether loader/games/Pad_Test.exe is that file
 *
 * zig cc compiles for the PlayStation's processor (MIPS I, little endian, no operating system) and links at
 * 0x80010000; this script then lifts the program out of the ELF file and puts the 2048-byte "PS-X EXE" header in
 * front of it, which is all a PlayStation program file is. No licence text of anybody else goes into the header.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { zig } = require('../core/build');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'padtest');
const OUT = path.join(ROOT, 'loader', 'games', 'Pad_Test.exe');
const BASE = 0x80010000;
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');

/** the loadable parts of a 32-bit little-endian ELF file, as one image starting at BASE */
function image(elf) {
    if (elf.readUInt32BE(0) !== 0x7f454c46 || elf[4] !== 1 || elf[5] !== 1) throw new Error('not a 32-bit little-endian ELF file');
    const entry = elf.readUInt32LE(0x18), phoff = elf.readUInt32LE(0x1c), phsize = elf.readUInt16LE(0x2a), phnum = elf.readUInt16LE(0x2c);
    const parts = [];
    let end = BASE;
    for (let i = 0; i < phnum; i++) {
        const p = phoff + i * phsize;
        if (elf.readUInt32LE(p) !== 1) continue;                   // PT_LOAD
        const off = elf.readUInt32LE(p + 4), addr = elf.readUInt32LE(p + 8), size = elf.readUInt32LE(p + 16);
        if (!size) continue;
        if (addr < BASE) throw new Error('a part of the program lies below 0x80010000');
        parts.push({ off, addr, size });
        end = Math.max(end, addr + size);
    }
    const body = Buffer.alloc(Math.ceil((end - BASE) / 2048) * 2048);
    parts.forEach((p) => elf.copy(body, p.addr - BASE, p.off, p.off + p.size));
    return { entry, body };
}

function psexe(entry, body) {
    const head = Buffer.alloc(2048);
    head.write('PS-X EXE', 0, 'latin1');
    head.writeUInt32LE(entry, 0x10);                               // where it starts
    head.writeUInt32LE(BASE, 0x18);                                // where it is loaded
    head.writeUInt32LE(body.length, 0x1c);
    head.writeUInt32LE(0x801fff00, 0x30);                          // the stack, at the top of the 2 MB
    return Buffer.concat([head, body]);
}

function build() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps1-padtest-'));
    try {
        const z = zig();
        const elf = path.join(tmp, 'padtest.elf');
        const obj = path.join(tmp, 'padtest.o');
        // Compiled and linked in two steps: asked to do both, zig would build its own support library for MIPS I
        // first, which it cannot, and which the program does not use.
        const run = (args, what) => {
            const r = spawnSync(z[0], z.slice(1).concat(args), { cwd: SRC, encoding: 'utf8' });
            const said = (r.stderr || '').split(/\r?\n/).filter((l) => l.trim() && !/MIPS-I support is experimental/.test(l)).join('\n');
            if (r.status !== 0) throw new Error(what + ' failed\n' + (said || r.stdout || r.error));
            if (said) console.error(said);
        };
        run(['cc', '-target', 'mipsel-freestanding', '-mcpu=mips1', '-O2', '-ffreestanding', '-fno-builtin',
            '-fno-pic', '-mno-abicalls', '-G0', '-msoft-float', '-fno-stack-protector', '-fno-unwind-tables',
            '-fno-asynchronous-unwind-tables', '-fno-ident', '-Wall', '-c', 'padtest.c', '-o', obj], 'zig cc');
        run(['ld.lld', '-T', 'link.ld', '--build-id=none', '-o', elf, obj], 'zig ld.lld');
        const im = image(fs.readFileSync(elf));
        return psexe(im.entry, im.body);
    } finally {
        fs.rmSync ? fs.rmSync(tmp, { recursive: true, force: true }) : null;
    }
}

if (require.main === module) {
    try {
        const exe = build();
        if (process.argv.indexOf('--check') >= 0) {
            const same = fs.existsSync(OUT) && sha(fs.readFileSync(OUT)) === sha(exe);
            console.log('build-padtest: loader/games/Pad_Test.exe ' + (same ? 'is what the source builds' : 'DIFFERS from what the source builds'));
            process.exit(same ? 0 : 1);
        }
        fs.mkdirSync(path.dirname(OUT), { recursive: true });
        fs.writeFileSync(OUT, exe);
        console.log('build-padtest: ' + path.relative(ROOT, OUT) + ', ' + exe.length + ' bytes, SHA-256 ' + sha(exe));
    } catch (e) {
        console.error('build-padtest: ' + e.message);
        process.exit(1);
    }
}
module.exports = { build };
