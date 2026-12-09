'use strict';
/** core-try.js - run the emulator by itself, without app or loader, and look at what it does. Development only.
 *
 *   node tools/core-try.js [--game FILE] [--seconds N] [--hold cross,up,...] [--lx N --ly N] [--png FILE]
 *                          [--save] [--resume] [--var key=value]... [--dir FOLDER] [--digital] [--raw]
 *
 * Starts loader/ps1-core (through WSL on Windows) with loader/games/Pad_Test.exe unless told otherwise, lets it run,
 * holds the named buttons from half a second in, and prints what came back: the game's facts, the figures of every
 * second, how loud the sound was. --png keeps the last picture. Memory card and state go to --dir (.cache/try).
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const core = require('../loader/core');
const link = require('../app/corelink');
const png = require('./png');

const ROOT = path.resolve(__dirname, '..');
const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : d; };
const flag = (name) => argv.indexOf('--' + name) >= 0;
const all = (name) => argv.reduce((a, v, i) => (v === '--' + name ? a.concat(argv[i + 1]) : a), []);

function main() {
    const dir = path.resolve(opt('dir', path.join(ROOT, '.cache', 'try')));
    fs.mkdirSync(dir, { recursive: true });
    const game = path.resolve(opt('game', path.join(ROOT, 'loader', 'games', 'Pad_Test.exe')));
    const name = path.basename(game).replace(/\.[^.]+$/, '');
    const vars = {};
    all('var').forEach((kv) => { const i = kv.indexOf('='); if (i > 0) vars[kv.slice(0, i)] = kv.slice(i + 1); });
    const c = core.command(core.gameArgs({ system: opt('system', dir), game, card: path.join(dir, name + '.mcd'),
        state: path.join(dir, name + '.state'), resume: flag('resume'), vars }));
    const seconds = Number(opt('seconds', 3));
    const hold = String(opt('hold', '')).split(',').filter(Boolean)
        .reduce((m, n) => m | (link.PAD[n.toUpperCase()] || 0), 0);
    const kind = flag('digital') ? 1 : 2;
    console.log('core-try: ' + c.how + ', ' + path.relative(ROOT, game));
    const child = spawn(c.file, c.args, { stdio: ['pipe', 'pipe', flag('raw') ? 'inherit' : 'ignore'], windowsHide: true });
    let last = null, pictures = 0, peak = 0, samples = 0, loud = 0;
    const t0 = Date.now();
    const send = (b) => { if (!child.stdin.destroyed) child.stdin.write(b); };
    const reader = new link.Reader((type, p) => {
        if (type === 'f') { last = { w: p.readUInt16LE(0), h: p.readUInt16LE(2), n: p.readUInt32LE(4), px: Buffer.from(p.slice(8)) }; pictures++; }
        else if (type === 'a') {
            for (let i = 0; i + 1 < p.length; i += 2) { const v = Math.abs(p.readInt16LE(i)); if (v > peak) peak = v; if (v > 1000) loud++; }
            samples += p.length / 4;
        } else if (type === 'g') {
            console.log('game   ' + p.toString());
            send(link.pad(0, kind, 0, 0, 0, 0, 0));
            send(link.byte('R', 1));
            // the clock starts here: through WSL the emulator takes seconds to appear
            setTimeout(() => send(link.pad(0, kind, hold, Number(opt('lx', 0)), Number(opt('ly', 0)), Number(opt('rx', 0)), Number(opt('ry', 0)))), 500);
            setTimeout(() => { if (flag('save')) send(link.packet('S')); }, seconds * 1000 - 300);
            setTimeout(() => send(link.byte('Q', flag('save') ? 1 : 0)), seconds * 1000);
        } else console.log({ h: 'hello  ', l: 'log    ', t: 'figures', s: 'saved  ', e: 'ended  ', d: 'disc   ' }[type] + ' ' + p.toString()
            + (flag('times') ? '  @' + (Date.now() - t0) + ' ms' : ''));
    }, (why) => console.log('core-try: ' + why));
    child.stdout.on('data', (d) => reader.push(d));
    child.on('error', (e) => { console.error('core-try: ' + e.message); process.exit(1); });
    const beat = setInterval(() => send(link.packet('T')), 500);
    child.on('exit', (code, sig) => {
        clearInterval(beat);
        console.log('core-try: ended ' + (sig || code) + ', ' + pictures + ' pictures, ' + samples + ' sound frames, peak ' + peak
            + ', loud ' + loud);
        const out = opt('png', null);
        if (out && last) {
            fs.writeFileSync(path.resolve(out), png.encode(last.w, last.h, last.px));
            console.log('core-try: picture ' + last.n + ', ' + last.w + 'x' + last.h + ' -> ' + out);
        }
        process.exit(0);
    });
}
main();
