'use strict';
/** core.js - where the emulator program (ps1-core) is, and how it is started on this machine.
 *
 * On the head unit, and on any x86-64 Linux, it is the file next to this one. There is no Windows build of it: on a
 * Windows PC the same Linux file is run through WSL (development only), with the paths rewritten for it.
 * PS1_CORE=<file.js> puts a stand-in in its place (test/fake-core.js), which is how the tests run on Windows.
 */
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const BIN = path.join(__dirname, 'ps1-core');
const WIN = process.platform === 'win32';

/** C:\a\b -> /mnt/c/a/b */
function wslPath(p) {
    const a = path.resolve(p);
    const m = /^([A-Za-z]):[\\/](.*)$/.exec(a);
    return m ? '/mnt/' + m[1].toLowerCase() + '/' + m[2].replace(/\\/g, '/') : a.replace(/\\/g, '/');
}

/** a path as the emulator sees it: the same on a head unit; another where a PC runs the emulator through WSL (what a list of discs is written with) */
const seen = (p) => (WIN && !process.env.PS1_CORE ? wslPath(p) : p);

/** {file, args, how} for running ps1-core with `args`; entries of the form {path: p} are paths, rewritten where needed */
function command(args) {
    const standIn = process.env.PS1_CORE;
    const flat = (conv) => args.map((a) => (a && typeof a === 'object' ? conv(a.path) : String(a)));
    if (standIn) return { file: process.execPath, args: [path.resolve(standIn)].concat(flat((p) => p)), how: 'stand-in' };
    if (WIN) return { file: 'wsl.exe', args: ['-e', 'env', 'PS1_CORE_ALLOW_ROOT=1', wslPath(BIN)].concat(flat(wslPath)), how: 'wsl' };
    return { file: BIN, args: flat((p) => p), how: 'native' };
}

/** the arguments for one game: o = {system, game, card, state, resume, vars: {key: value}} */
function gameArgs(o) {
    const a = ['--system', { path: o.system }, '--game', { path: o.game }];
    if (o.card) a.push('--card', { path: o.card });
    if (o.state) a.push('--state', { path: o.state });
    if (o.resume) a.push('--resume');
    Object.keys(o.vars || {}).forEach((k) => a.push('--var', k + '=' + o.vars[k]));
    return a;
}

const present = () => !!process.env.PS1_CORE || fs.existsSync(BIN);

/** run it to the end with a few arguments (--version, --check, --free): {ok, out, err} */
function ask(args, ms) {
    if (!present()) return { ok: false, out: '', err: 'ps1-core is not here' };
    const c = command(args);
    const r = spawnSync(c.file, c.args, { encoding: 'utf8', timeout: ms || 15000, windowsHide: true });
    return { ok: r.status === 0, out: String(r.stdout || '').trim(), err: String(r.stderr || (r.error && r.error.message) || '').trim() };
}

/** free bytes in a folder, or -1 when it cannot be told */
function free(dir) {
    if (WIN && !process.env.PS1_CORE) return -1;       // (through WSL the question takes seconds: not asked)
    const r = ask(['--free', { path: dir }], 5000);
    const n = r.ok ? Number(r.out.split(/\s+/).pop()) : NaN;
    return isFinite(n) ? n : -1;
}

module.exports = { BIN, command, gameArgs, present, ask, free, wslPath, seen };
