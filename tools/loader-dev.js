'use strict';
/**
 * The PS1 game loader (loader/) on a PC, for the emulator of the app: without it the app has no games and no
 * PlayStation, there as on the car. It keeps the games, runs the emulator program on them, and opens the page
 * a phone sends games through: a phone on the PC's network can scan the code.
 *
 * tools/emu.js starts it (npm run emu). Here the loader runs as you, changes no firewall, and serves on the PC's
 * own addresses while the app's screen is up. The PC's own firewall may ask whether Node.js may be reached: the
 * phone needs that.
 *
 *   the games       .cache/library (git-ignored; PS1_LIBRARY names another folder): games/<Game>/..., saves/, bios/
 *   USB sticks      .cache/media/<any name>/ps1/... stands in for /media (PS1_MEDIA names another folder)
 *   the emulator    loader/ps1-core, a Linux program: run as it is on Linux, through WSL on Windows (it takes a few
 *                   seconds to start there). Where neither is to be had, or with fake: true, test/fake-core.js
 *                   stands in: a picture that shows the pad, and no PlayStation.
 *
 * start() -> { socket: what the app connects to (PS1_LOADER_SOCK), library, core: 'native' | 'wsl' | 'stand-in', stop() }
 * start({ service: { ... } }) hands more to the loader's createService (a stand-in for a USB gamepad: its
 * padFind and padPipe, as test/run.js uses them; Windows and macOS have no usbfs to read a real one through).
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { ROOT } = require('./setup');

/** which emulator there is to run here (and PS1_CORE set for the stand-in) */
function pickCore(fake) {
    const standIn = path.join(ROOT, 'test', 'fake-core.js');
    if (process.env.PS1_CORE) return 'stand-in';
    const real = fs.existsSync(path.join(ROOT, 'loader', 'ps1-core'));
    if (!fake && real && process.platform === 'linux' && process.arch === 'x64') return 'native';
    if (!fake && real && process.platform === 'win32') {
        const r = spawnSync('wsl.exe', ['-e', 'true'], { timeout: 20000, windowsHide: true });
        if (r.status === 0) return 'wsl';
    }
    process.env.PS1_CORE = standIn;
    return 'stand-in';
}

function start(opts) {
    const log = (opts && opts.log) || ((s) => console.log('loader: ' + s));
    const tag = 'clucraft-ps1-loader-' + process.pid;
    // (Windows has pipes of this kind of name where other systems have socket files)
    const socket = process.platform === 'win32' ? '\\\\.\\pipe\\' + tag : path.join(os.tmpdir(), tag + '.sock');
    const library = path.resolve(process.env.PS1_LIBRARY || path.join(ROOT, '.cache', 'library'));
    const media = path.resolve(process.env.PS1_MEDIA || path.join(ROOT, '.cache', 'media'));
    [library, media].forEach((d) => d.split(path.sep).reduce((dir, part) => { const next = dir ? dir + path.sep + part : part || path.sep; if (!fs.existsSync(next)) fs.mkdirSync(next); return next; }, ''));
    if (process.platform !== 'win32') { try { fs.unlinkSync(socket); } catch (e) { /* none */ } }
    const core = pickCore(opts && opts.fake);
    const { createService } = require(path.join(ROOT, 'loader', 'service'));
    const service = createService(Object.assign({ listen: socket, library, media, interfaces: ['*'], nft: null, asSelf: true, exit: false, idleMs: 1e12, soundPipe: null, log }, (opts && opts.service) || {}));
    const stop = () => {
        try { service.stop(0); } catch (e) { /* stopped */ }
        if (process.platform !== 'win32') { try { fs.unlinkSync(socket); } catch (e) { /* gone */ } }
    };
    return { socket, library, media, core, stop };
}

module.exports = { start, pickCore };
