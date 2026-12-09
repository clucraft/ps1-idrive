'use strict';
/**
 * The licence texts that go out with the app and with the loader, from the repository's own and the emulator's:
 *
 *   node tools/licenses.js          writes them
 *   node tools/licenses.js --check  says whether they are what it would write (the tests ask this)
 *
 * The kit packs two files of an app's folder that are not code: LICENSE and NOTICE, by those names. The MGU Store
 * installs the files loader/component.json lists. So each folder carries its own copies:
 *
 *   app/LICENSE, app/NOTICE          the repository's (MIT; NOTICE says what is whose)
 *   loader/LICENSE, loader/NOTICE    the same two
 *   loader/COPYING.GPL-3             the licence ps1-core, the emulator, is passed on under
 *   loader/COPYING.GPL-2             PCSX-ReARMed's own licence file
 *   loader/COPYING.LGPL-2.1          lightrec's
 *   loader/COPYING.LGPL-3            GNU lightning's (with COPYING.GPL-3, which it adds to)
 *   loader/LICENSE.libchdr           libchdr's
 *
 * The emulator's parts are read from the submodule vendor/pcsx_rearmed; without it (a checkout that never built
 * the emulator) the files in loader/ are left as they are, and --check checks the others.
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const VENDOR = 'vendor/pcsx_rearmed/';
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
const FROM_VENDOR = {
    'loader/COPYING.GPL-2': 'COPYING',
    'loader/COPYING.GPL-3': 'deps/lightning/COPYING',
    'loader/COPYING.LGPL-3': 'deps/lightning/COPYING.LESSER',
    'loader/COPYING.LGPL-2.1': 'deps/lightrec/COPYING',
    'loader/LICENSE.libchdr': 'deps/libchdr/LICENSE.txt',
};

function texts() {
    const t = { 'app/LICENSE': read('LICENSE'), 'app/NOTICE': read('NOTICE'), 'loader/LICENSE': read('LICENSE'), 'loader/NOTICE': read('NOTICE') };
    if (fs.existsSync(path.join(ROOT, VENDOR, 'COPYING'))) Object.keys(FROM_VENDOR).forEach((f) => { t[f] = read(VENDOR + FROM_VENDOR[f]); });
    return t;
}

function main(check) {
    const t = texts();
    let differ = 0;
    Object.keys(t).forEach((f) => {
        const file = path.join(ROOT, f);
        const have = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : null;
        if (have === t[f]) return;
        differ++;
        if (check) console.log('licenses: ' + f + ' is not what tools/licenses.js writes');
        else { fs.writeFileSync(file, t[f]); console.log('licenses: wrote ' + f); }
    });
    // (a loader without the emulator's licences is not to be passed on, whether or not the submodule is here)
    Object.keys(FROM_VENDOR).forEach((f) => { if (!fs.existsSync(path.join(ROOT, f))) { differ++; console.log('licenses: ' + f + ' is missing (git submodule update --init vendor/pcsx_rearmed, then run this again)'); } });
    return differ;
}

module.exports = { texts, FROM_VENDOR };

if (require.main === module) {
    const check = process.argv.indexOf('--check') >= 0;
    const n = main(check);
    process.exit(n && check ? 1 : 0);
}
