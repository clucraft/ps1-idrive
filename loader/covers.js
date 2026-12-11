'use strict';
/**
 * covers.js - the games' covers, as the PS1 game loader keeps them: a small PNG a game, in <library>/covers/.
 *
 * The page a phone sends games through makes the cover: it looks a game's box art up by its name, or takes a
 * picture the phone picks, makes it as small as the app shows it (SIDE pixels each way at most; the head unit
 * draws a picture without smoothing, so it is kept at the size it is shown) and sends it as a PNG. What arrives
 * is checked here for being that: a PNG by its header and by the layout of its parts, 8 bits a channel, not
 * interlaced, no bigger than SIDE either way, no longer than MAX_COVER. Its pixels are not unpacked here: the
 * app does that when it shows the cover, with a limit on what may come out (app/png.js).
 *
 * A cover is named as its game's memory card is (games.saveName), with .png: the same game from the car and from
 * a USB stick share it. The page takes one only for a game it has saved, and it goes when that game is removed.
 * A game on a USB stick may bring its own picture: a .png named as the game beside its file, or in its folder
 * (named as the folder, or "cover.png"); that one may be bigger (MAX_ART), and the app makes it small.
 *
 * The app cannot read the library (it is another user's), so it asks the service for a game's picture
 * ("cover", service.js), which hands over the file's bytes as they are: bytes() reads them, a plain file only,
 * never through a link, and no more than it was told.
 *
 * Part of the PS1 game loader (ps1-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const path = require('path');
const games = require('./games');

const COVERS = 'covers';            // the covers folder, in the library
const SIDE = 256;                   // a cover's width and height, at most (app/covers.js: SIDE)
const MAX_COVER = 320 << 10;        // one cover (app/covers.js reads no bigger one)
const MAX_FOLDER = 16 << 20;        // all of them together
const MAX_ART = 2 << 20;            // a picture a USB stick's game brings (app/covers.js: MAX_ART)
const SIGN = [137, 80, 78, 71, 13, 10, 26, 10];

/** an error whose message is for the person at the phone */
function refused(message) { const e = new Error(message); e.refused = true; return e; }

/** why `data` is no cover, or null when it is one */
function refuse(data) {
    if (!data || data.length < 57) return 'not a PNG picture';
    if (data.length > MAX_COVER) return 'bigger than ' + (MAX_COVER >> 10) + ' KB';
    for (let i = 0; i < 8; i++) if (data[i] !== SIGN[i]) return 'not a PNG picture';
    if (data.readUInt32BE(8) !== 13 || data.toString('latin1', 12, 16) !== 'IHDR') return 'not a PNG picture';
    const w = data.readUInt32BE(16), h = data.readUInt32BE(20);
    if (!(w >= 1 && w <= SIDE && h >= 1 && h <= SIDE)) return 'not ' + SIDE + ' pixels each way at most';
    if (data[24] !== 8 || (data[25] !== 2 && data[25] !== 6) || data[26] !== 0 || data[27] !== 0 || data[28] !== 0) return 'not a PNG of the kind the page makes';
    // its parts, one after the other to its end: the header, the packed pixels, the end, and nothing after it
    let p = 8, packed = 0, ended = false;
    while (p + 12 <= data.length && !ended) {
        const len = data.readUInt32BE(p), name = data.toString('latin1', p + 4, p + 8);
        if (len > data.length - p - 12 || !/^[A-Za-z]{4}$/.test(name)) return 'a damaged picture';
        if (name === 'IDAT') packed += len;
        if (name === 'IEND') ended = true;
        p += 12 + len;
    }
    if (!ended || p !== data.length || !packed) return 'a damaged picture';
    return null;
}

const dirOf = (lib) => path.join(lib || games.LIBRARY, COVERS);
/** a game's name as the list has it, from its folder's: the name its saves and its cover are kept under */
const shownName = (folder) => String(folder).replace(/_/g, ' ').replace(/\s+/g, ' ').trim() || String(folder);
/** the cover's file name for a game of this name (a game of the list: its name; a game the page saved: its folder's) */
function coverName(name) {
    const n = games.clean(shownName(name), 80);
    return n ? n + '.png' : null;
}

/** the covers in the library: [{ name, size }]. None while there is no folder. */
function list(lib) {
    return games.filesIn(dirOf(lib)).filter((f) => /\.png$/i.test(f.name)).filter((f) => { try { return fs.lstatSync(path.join(dirOf(lib), f.name)).isFile(); } catch (e) { return false; } });
}

/** a picture among these file names, by its name without the ending, whatever its letters' case: the file's name, or null */
const among = (names, base) => names.filter((n) => /\.png$/i.test(n) && n[0] !== '.' && n.slice(0, -4).toLowerCase() === String(base).toLowerCase())[0] || null;
/** the names in a folder ([] when it cannot be read); `seen`, a Map, remembers them while many games are asked about */
function namesIn(dir, seen) {
    if (seen && seen.has(dir)) return seen.get(dir);
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { /* not there */ }
    if (seen) seen.set(dir, names);
    return names;
}

/**
 * Where a game's picture is: { cover: a file in the covers folder, or null; art: a file the game brought, or null }.
 * game: one of games.list(). seen: a Map to share between the games of one listing (a folder is read once).
 */
function find(lib, game, seen) {
    const dir = dirOf(lib), name = coverName(game.name), hit = name ? among(namesIn(dir, seen), name.slice(0, -4)) : null;
    let art = null;
    if (game.where !== 'car' && game.dir) {
        const names = namesIn(game.dir, seen);
        // a game that is a file: a picture of its name beside it; one that is a folder: a picture in it, named as the folder or "cover"
        const n = game.loose ? among(names, games.base(game.start)) : among(names, path.basename(game.dir)) || among(names, 'cover');
        if (n) art = path.join(game.dir, n);
    }
    return { cover: hit ? path.join(dir, hit) : null, art };
}

/** the games the page saved (games.carGames) with whether each has a cover: the same, with cover: true | false */
function mark(carGames, lib) {
    let have = [];
    try { have = list(lib); } catch (e) { /* none to be read */ }
    return carGames.map((g) => Object.assign({}, g, { cover: !!(coverName(g.name) && among(have.map((c) => c.name), coverName(g.name).slice(0, -4))) }));
}

/** the folder of a game the page saved, as it is named in the library, or null */
function carGame(lib, rawGame) {
    const asked = games.clean(rawGame, 80);
    if (!asked) return null;
    return games.foldersIn(path.join(lib, 'games')).filter((n) => n.toLowerCase() === asked.toLowerCase())[0] || null;
}

/**
 * Puts a game's cover into the covers folder: { name: the game's folder, size, replaced }. Throws (refused: true)
 * when it is no cover, the page has no such game, or there is no room.
 */
function save(lib, rawGame, data) {
    const why = refuse(data);
    if (why) throw refused(why);
    const game = carGame(lib, rawGame), name = game && coverName(game);
    if (!name) throw refused('no such game in the car');
    const dir = dirOf(lib);
    games.mkdirs(dir);
    const have = list(lib), same = have.filter((c) => c.name.toLowerCase() === name.toLowerCase());
    if (have.filter((c) => c.name.toLowerCase() !== name.toLowerCase()).reduce((n, c) => n + c.size, 0) + data.length > MAX_FOLDER) throw refused('no room for more covers: the covers folder holds ' + (MAX_FOLDER >> 20) + ' MB at most');
    const tmp = path.join(dir, '.' + name + '.' + process.pid + '.part');
    const fd = fs.openSync(tmp, 'wx', 0o644);          // (never through a link someone left there)
    try {
        fs.writeSync(fd, data, 0, data.length, 0);
        fs.fsyncSync(fd);
    } catch (e) {
        try { fs.closeSync(fd); fs.unlinkSync(tmp); } catch (e2) { /* nothing to clear */ }
        throw e;
    }
    fs.closeSync(fd);
    same.filter((c) => c.name !== name).forEach((c) => { try { fs.unlinkSync(path.join(dir, c.name)); } catch (e) { /* gone */ } });
    // (a link left where the cover goes is taken away, not written through)
    try { if (fs.lstatSync(path.join(dir, name)).isSymbolicLink()) fs.unlinkSync(path.join(dir, name)); } catch (e) { /* nothing there */ }
    fs.renameSync(tmp, path.join(dir, name));
    return { name: game, size: data.length, replaced: same.length > 0 };
}

/** a file's bytes: a plain file, not a link, no bigger than max; null otherwise */
function bytes(file, max) {
    let fd = null;
    try {
        if (!fs.lstatSync(file).isFile()) return null;
        fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        const st = fs.fstatSync(fd);
        if (!st.isFile() || st.size > max || st.size < 1) return null;
        const b = Buffer.alloc(st.size);
        return fs.readSync(fd, b, 0, b.length, 0) === b.length ? b : null;
    } catch (e) { return null; } finally { if (fd !== null) { try { fs.closeSync(fd); } catch (e) { /* closed */ } } }
}

/** the cover of a game the page saved: its bytes, or null when it has none */
function read(lib, rawGame) {
    const game = carGame(lib, rawGame), name = game && coverName(game);
    const hit = name ? among(list(lib).map((c) => c.name), name.slice(0, -4)) : null;
    return hit ? bytes(path.join(dirOf(lib), hit), MAX_COVER) : null;
}

/** takes the cover of a game of this name (its folder's, or the list's) out of the folder; false when it has none */
function remove(lib, rawGame) {
    const name = coverName(games.clean(rawGame, 80) || '');
    if (!name) return false;
    const hit = list(lib).filter((c) => c.name.toLowerCase() === name.toLowerCase());
    hit.forEach((c) => { try { fs.unlinkSync(path.join(dirOf(lib), c.name)); } catch (e) { /* gone */ } });
    return hit.length > 0;
}

/** files a save that was cut short left behind */
function sweep(lib) {
    try { fs.readdirSync(dirOf(lib)).filter((n) => /^\..*\.part$/.test(n)).forEach((n) => { try { fs.unlinkSync(path.join(dirOf(lib), n)); } catch (e) { /* gone */ } }); } catch (e) { /* no folder yet */ }
}

module.exports = { COVERS, SIDE, MAX_COVER, MAX_FOLDER, MAX_ART, refuse, coverName, shownName, list, find, mark, save, bytes, read, remove, sweep };
