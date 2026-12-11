'use strict';
/**
 * pictures.js - reads a game's picture for the app: a cover out of the library, or the picture a game on a USB
 * stick brought.
 *
 * The app cannot read the library or a stick itself (they are not its user's), and the service, which is root,
 * reads no file that somebody else wrote. So the service starts this as its own process, as the user "nobody",
 * as it does the page and the emulator: whatever this can read, nobody can. It is told a file and how big it
 * may be, and answers with its bytes when it is a plain file (never through a link) that begins as a PNG does.
 * The paths come from the service's own list of the games (games.js, covers.js), never from a request.
 *
 * It talks to the service over the channel fork() gives a child:
 *   from it   { n, file, max }
 *   to it     { n, png: the file's bytes in base64, or null }
 *
 * Part of the PS1 game loader (ps1-idrive, MIT). Runs on the head unit's Node 8.
 */
const covers = require('./covers');

const SIGN = [137, 80, 78, 71, 13, 10, 26, 10];

/** the picture's bytes, or null when it is none to hand over */
function picture(file, max) {
    if (typeof file !== 'string' || !(max > 0)) return null;
    const b = covers.bytes(file, Math.min(max, covers.MAX_ART));
    if (!b || b.length < 33) return null;
    for (let i = 0; i < 8; i++) if (b[i] !== SIGN[i]) return null;
    return b;
}

if (require.main === module) {
    process.on('message', (m) => {
        if (!m || typeof m.n !== 'number') return;
        const b = picture(m.file, m.max);
        if (process.connected) process.send({ n: m.n, png: b ? b.toString('base64') : null });
    });
    // the service is gone: so is this
    process.on('disconnect', () => process.exit(0));
    process.on('SIGTERM', () => process.exit(0));
}

module.exports = { picture };
