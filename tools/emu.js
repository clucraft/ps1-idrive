'use strict';
/**
 * The live emulator on the app (no car, no BMW SDK):
 *
 *   node tools/emu.js [--port 8077] [--no-touch] [--bg screenshot.png] [--no-loader] [--fake-core] [--pad]   ->  http://localhost:8077
 *
 * Runs the kit's emulator (vendor/idrive7-apps kit/tools/emu.js) on app/. A save in app/ rebuilds and restarts
 * the app.
 *
 * The PS1 game loader runs beside it (tools/loader-dev.js): it has the games (.cache/library, and what a phone on
 * the PC's network sends through "Add games"), and runs the PlayStation emulator: the real one on Linux and,
 * through WSL, on Windows; test/fake-core.js where there is neither, or with --fake-core. --no-loader leaves the
 * loader out: the app then says what it says on a car without it.
 *
 * --pad: a USB gamepad plugged into this computer plays, read as on the head unit (the app's setting "USB
 * gamepad" is on at first). The pad must be free of its kernel driver; on Windows, handed to WSL
 * (tools/pad-try.js says how, and shows the pad's buttons without the emulator).
 */
const path = require('path');
const { spawn } = require('child_process');
const { setup, ROOT, KIT, APP_ID } = require('./setup');

setup();
console.log('emu: the app\'s own data (settings, the game played last) in ' + path.relative(ROOT, path.join(KIT, 'preview', 'emu', APP_ID)));
const own = ['--no-loader', '--no-phone', '--fake-core', '--pad'], given = process.argv.slice(2);
const args = given.filter((a) => own.indexOf(a) < 0);
let loader = null;
if (given.indexOf('--no-loader') < 0 && given.indexOf('--no-phone') < 0) {
    try {
        loader = require('./loader-dev').start({ fake: given.indexOf('--fake-core') >= 0, service: given.indexOf('--pad') >= 0 ? require('./pad-try').forLoader() : undefined });
        process.env.PS1_LOADER_SOCK = loader.socket;        // (the app the emulator starts gets it)
        console.log('emu: the PS1 game loader runs here too: games in ' + path.relative(ROOT, loader.library) + ', the emulator ' +
            (loader.core === 'stand-in' ? 'a stand-in (test/fake-core.js: no PlayStation in it)' : loader.core === 'wsl' ? 'loader/ps1-core through WSL' : 'loader/ps1-core'));
        if (given.indexOf('--pad') >= 0) console.log('emu: a gamepad of this computer plays');
    } catch (e) { console.log('emu: the PS1 game loader did not start (' + e.message + '): the app will say it is missing'); }
}
const child = spawn(process.execPath, [path.join(KIT, 'kit', 'tools', 'emu.js'), APP_ID].concat(args), { cwd: KIT, stdio: 'inherit' });
const stop = (code) => { try { child.kill(); } catch (e) { /* gone */ } if (loader) loader.stop(); process.exit(code || 0); };
child.on('exit', (code) => stop(code));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
