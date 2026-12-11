'use strict';
/**
 * games.js - the PlayStation games the loader knows, where they are kept, and what it takes from a phone.
 *
 * A PlayStation game is a disc: hundreds of megabytes, often in several files (a .cue sheet and its .bin tracks,
 * or one .chd or .pbp). So the games are not in the app's folder, as the NES and SNES games are - an app's data
 * folder is small and is emptied when the app crashes. They are in the loader's own folder, and on USB sticks:
 *
 *   <library>/games/<Game>/...     what the phone page saved: one folder a game, its files in it
 *   <library>/saves/<Game>.mcd     the game's memory card (the 128 KB every emulator reads), <Game>.state where it
 *                                  was left
 *   <library>/lists/<Game>.m3u     the discs of a game of several, in order, when the game brought no such list
 *   <library>/bios/                PlayStation BIOS files (512 KB), if the owner has sent one: the emulator plays
 *                                  without, and better with
 *   <library>/covers/<Game>.png    the game's cover, as the phone page sent it (covers.js)
 *   /media/<stick>/ps1/            a USB stick's games (or PS1, psx, playstation): files, or one folder a game.
 *                                  Read where they are; a stick is never written to.
 *   <this folder>/games/           what came with the loader: Pad Test
 *
 * <library> is /var/opt/clucraft-ps1-loader/library on the head unit and belongs to the user "nobody", as whom
 * the page and the emulator run. Nothing here takes a path from a request: a game is named by an id out of the
 * list, and the list is made here.
 *
 * Part of the PS1 game loader (ps1-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const path = require('path');

const APP = 'clucraft_ps1';
const OAP_DIR = '/var/opt/public/oap';
const LIBRARY = '/var/opt/clucraft-ps1-loader/library';
const MEDIA = '/media';
const BUILT_IN = path.join(__dirname, 'games');
const USB_FOLDER = /^(ps1|psx|playstation)$/i;
const TAKEN = /\.(cue|chd|pbp|iso|img|bin|m3u|ccd|sub|mdf|mds|sbi|toc|exe)$/i;   // a file of a game
const IS_ZIP = /\.zip$/i;
const MAX_FILE = 3 * 1024 * 1024 * 1024;    // one file (a .pbp of four discs is under 2 GB)
const RESERVE = 512 * 1024 * 1024;          // the disk keeps this much free, whatever is sent
const MAX_GAMES = 500;
const IN_GAME = 150;                        // files of one game (a disc of many music tracks has a .bin for each)
const BIOS_SIZE = 512 * 1024;
const CARD_SIZE = 128 * 1024;
const RUN_AS = 'nobody';

const ext = (n) => { const m = /\.[^.]+$/.exec(n); return m ? m[0].toLowerCase() : ''; };
const base = (n) => n.replace(/\.[^.]+$/, '');
const refused = (message) => { const e = new Error(message); e.refused = true; return e; };

/** "Disc 2" before "Disc 10" */
function natural(a, b) {
    const ax = String(a).toLowerCase().match(/\d+|\D+/g) || [], bx = String(b).toLowerCase().match(/\d+|\D+/g) || [];
    for (let i = 0; i < Math.min(ax.length, bx.length); i++) {
        if (ax[i] === bx[i]) continue;
        if (/^\d/.test(ax[i]) && /^\d/.test(bx[i])) { const d = Number(ax[i]) - Number(bx[i]); if (d) return d; continue; }
        return ax[i] < bx[i] ? -1 : 1;
    }
    return ax.length - bx.length;
}

/**
 * Where the app `name` lives: { root, data, uid, gid }, or null while it is not installed. uid is the app's own
 * user, the number in its folder's name; gid the folder's group, which is the app's. (The loader's socket is
 * opened to that group, sockgroup.js.)
 */
function findApp(oapDir, name) {
    const dir = oapDir || OAP_DIR;
    let entries = [];
    try { entries = fs.readdirSync(dir).filter((d) => /^oap_\d+$/.test(d)); } catch (e) { return null; }
    for (let i = 0; i < entries.length; i++) {
        const root = path.join(dir, entries[i]);
        try {
            const pkg = JSON.parse(fs.readFileSync(path.join(root, 'source', 'package.json'), 'utf8'));
            if (!pkg || pkg.name !== (name || APP)) continue;
            return { root, data: path.join(root, 'data'), uid: Number(entries[i].slice(4)), gid: fs.statSync(root).gid };
        } catch (e) { /* not an app's folder, or not ours to read */ }
    }
    return null;
}

/** the user the page and the emulator run as: { uid, gid } out of <etc>/passwd. Throws when there is none. */
function runAs(etc) {
    const text = fs.readFileSync(path.join(etc || '/etc', 'passwd'), 'utf8');
    const line = text.split('\n').map((l) => l.split(':')).filter((f) => f[0] === RUN_AS)[0];
    const uid = line ? Number(line[2]) : NaN, gid = line ? Number(line[3]) : NaN;
    if (!(uid > 0 && gid > 0)) throw new Error('This head unit has no user "' + RUN_AS + '" to run the emulator as');
    return { uid, gid };
}

function mkdirs(dir) {
    if (fs.existsSync(dir)) return;
    mkdirs(path.dirname(dir));
    try { fs.mkdirSync(dir, 0o755); } catch (e) { if (e.code !== 'EEXIST') throw e; }
}

/** the library's folders; `as` { uid, gid }: made theirs (the service is root, the page and the emulator are not) */
function prepare(lib, as) {
    const l = { root: lib, games: path.join(lib, 'games'), saves: path.join(lib, 'saves'), lists: path.join(lib, 'lists'), bios: path.join(lib, 'bios'), covers: path.join(lib, 'covers') };
    [l.root, l.games, l.saves, l.lists, l.bios, l.covers].forEach((d) => {
        mkdirs(d);
        if (as) { try { const st = fs.statSync(d); if (st.uid !== as.uid || st.gid !== as.gid) fs.chownSync(d, as.uid, as.gid); } catch (e) { /* said when it is used */ } }
    });
    return l;
}

/** a name fit to be a file's or a folder's: no path, no odd letters, not hidden. '' when nothing is left. */
function clean(raw, max) {
    let n = String(raw == null ? '' : raw).replace(/\\/g, '/').split('/').pop();
    n = n.replace(/[^A-Za-z0-9 ._()[\]!&'+,#@~=-]/g, '_').replace(/\s+/g, ' ').replace(/^[ .]+/, '').replace(/[ .]+$/, '');
    if (n.length > max) n = n.slice(0, max).replace(/[ .]+$/, '');
    return /[A-Za-z0-9]/.test(n) ? n : '';
}
/** the name a file sent as `raw` is kept under, or null when it is no file of a game */
function safeFile(raw) {
    const n = clean(raw, 120);
    if (!n || !TAKEN.test(n)) return null;
    const b = clean(base(n), 110);
    return b ? b + ext(n) : null;
}
/** the name of a game's folder, from what was sent: a file's name without its ending, or a name as it is */
function safeGame(raw) {
    const n = clean(raw, 120);
    return clean(TAKEN.test(n) || IS_ZIP.test(n) ? base(n) : n, 80) || null;
}
/** a name as it was sent, made fit to be shown and logged */
const shown = (raw) => String(raw == null ? '' : raw).replace(/\\/g, '/').split('/').pop().replace(/[^\x20-\x7e]/g, '_').trim().slice(0, 80);

/** the regular files of a folder, [{ name, size }], hidden ones left out. [] when it cannot be read. */
function filesIn(dir) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return []; }
    const out = [];
    names.filter((n) => n[0] !== '.').forEach((n) => {
        try { const st = fs.statSync(path.join(dir, n)); if (st.isFile()) out.push({ name: n, size: st.size }); } catch (e) { /* gone */ }
    });
    return out.sort((a, b) => natural(a.name, b.name));
}
function foldersIn(dir) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch (e) { return []; }
    return names.filter((n) => n[0] !== '.').filter((n) => { try { return fs.statSync(path.join(dir, n)).isDirectory(); } catch (e) { return false; } }).sort(natural);
}

/** the discs an .m3u names, as written in it */
function listed(file) {
    try {
        return fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.trim()).filter((l) => l && l[0] !== '#');
    } catch (e) { return []; }
}

/**
 * What a game made of these files is started from: { start: a name or null, discs: [names] }.
 * A list of discs (.m3u) wins; then the sheets (.cue, .toc, .ccd, .mds), each a disc; then the discs that are one
 * file; a bare .bin only when nothing describes it; a program (.exe) last. More than one and no list: `discs`
 * has them in order and `start` is null - a list is to be written (resolve does).
 */
function pick(files) {
    const of = (re) => files.map((f) => f.name).filter((n) => re.test(n)).sort(natural);
    const m3u = of(/\.m3u$/i);
    if (m3u.length) return { start: m3u[0], discs: null };
    const order = [/\.cue$/i, /\.toc$/i, /\.(chd|pbp)$/i, /\.ccd$/i, /\.mds$/i, /\.(iso|img|mdf)$/i, /\.bin$/i, /\.exe$/i];
    for (let i = 0; i < order.length; i++) {
        let hit = of(order[i]);
        // a .ccd and a .mds only describe: the emulator is given the disc they belong to
        if (i === 3) hit = hit.map((n) => of(/\.img$/i).filter((x) => base(x).toLowerCase() === base(n).toLowerCase())[0]).filter(Boolean);
        if (i === 4) hit = hit.map((n) => of(/\.mdf$/i).filter((x) => base(x).toLowerCase() === base(n).toLowerCase())[0]).filter(Boolean);
        if (hit.length === 1) return { start: hit[0], discs: hit };
        if (hit.length > 1) return { start: null, discs: hit };
    }
    return { start: null, discs: [] };
}

const total = (files) => files.reduce((n, f) => n + f.size, 0);

/** one folder as one game, or null when nothing in it starts */
function folderGame(where, id, name, dir) {
    const files = filesIn(dir).filter((f) => TAKEN.test(f.name));
    const p = pick(files);
    if (!p.start && !(p.discs && p.discs.length)) return null;
    const discs = p.discs ? p.discs.length : Math.max(1, listed(path.join(dir, p.start)).length);
    return { id, name, where, dir, start: p.start, list: p.start ? null : p.discs, discs, size: total(files), files: files.length };
}

/** a folder of loose files (a USB stick's): every file a game is started from, as a game */
function looseGames(where, idBase, dir) {
    const files = filesIn(dir).filter((f) => TAKEN.test(f.name)), names = files.map((f) => f.name);
    const lower = (n) => n.toLowerCase(), has = (n) => names.map(lower).indexOf(n.toLowerCase()) >= 0;
    const inLists = [];
    names.filter((n) => /\.m3u$/i.test(n)).forEach((n) => listed(path.join(dir, n)).forEach((l) => inLists.push(l.replace(/\\/g, '/').split('/').pop().toLowerCase())));
    const anyCue = names.some((n) => /\.(cue|toc)$/i.test(n));
    const out = [];
    files.forEach((f) => {
        const n = f.name, e = ext(n), b = base(n);
        if (inLists.indexOf(n.toLowerCase()) >= 0) return;            // a disc of a game of several: the list is the game
        let size = f.size, discs = 1;
        if (e === '.m3u') {
            const d = listed(path.join(dir, n));
            discs = Math.max(1, d.length);
            size = d.reduce((s, l) => { try { return s + fs.statSync(path.join(dir, l)).size; } catch (e2) { return s; } }, 0);
        } else if (e === '.cue' || e === '.toc') {
            // what the sheet names, as far as it is here (a guess by name is enough for a size)
            size = files.filter((x) => /\.(bin|img)$/i.test(x.name) && x.name.toLowerCase().indexOf(b.toLowerCase()) === 0).reduce((s, x) => s + x.size, 0) || f.size;
        } else if (e === '.bin' || e === '.img') {
            if (anyCue || has(b + '.ccd') || has(b + '.cue')) { if (!(e === '.img' && has(b + '.ccd') && !has(b + '.cue'))) return; }
        } else if (e === '.mdf' || e === '.chd' || e === '.pbp' || e === '.iso' || e === '.exe') { /* a game as it is */ }
        else return;                                                  // .ccd .sub .mds .sbi: they go with another file
        out.push({ id: idBase + '/' + n, name: b, where, dir, start: n, list: null, discs, size, files: 1, loose: true });
    });
    return out;
}

/**
 * Every game there is: [{ id, name, where: 'own' | 'car' | 'usb', dir, start, list, discs, size, files, stick, loose }]
 * (loose: a file among others in its folder, not a folder of its own).
 * o: { library, media, builtIn } (the folders, when they are not the head unit's).
 */
function list(o) {
    const lib = (o && o.library) || LIBRARY, media = (o && o.media) || MEDIA, own = o && o.builtIn !== undefined ? o.builtIn : BUILT_IN;
    let out = [];
    if (own) out = out.concat(looseGames('own', 'own', own));
    foldersIn(path.join(lib, 'games')).forEach((n) => { const g = folderGame('car', 'car/' + n, n, path.join(lib, 'games', n)); if (g) out.push(g); });
    foldersIn(media).forEach((stick) => {
        foldersIn(path.join(media, stick)).filter((n) => USB_FOLDER.test(n)).forEach((folder) => {
            const dir = path.join(media, stick, folder), idBase = 'usb/' + stick + '/' + folder;
            const found = looseGames('usb', idBase, dir);
            foldersIn(dir).forEach((n) => { const g = folderGame('usb', idBase + '/' + n + '/', n, path.join(dir, n)); if (g) found.push(g); });
            found.forEach((g) => { g.stick = stick; });
            out = out.concat(found);
        });
    });
    out.forEach((g) => { g.name = g.name.replace(/_/g, ' ').replace(/\s+/g, ' ').trim() || g.name; });
    const rank = { car: 0, usb: 1, own: 2 };
    return out.sort((a, b) => rank[a.where] - rank[b.where] || natural(a.name, b.name)).slice(0, MAX_GAMES * 2);
}

/** the name a game's memory card and state are kept under: the same game from the car and from a stick share them */
const saveName = (game) => clean(game.name, 80) || 'game';

/** what is kept of a game: { card: bytes or 0, state: bytes or 0 } */
function saves(lib, game) {
    const size = (f) => { try { return fs.statSync(f).size; } catch (e) { return 0; } };
    const b = path.join(lib || LIBRARY, 'saves', saveName(game));
    return { card: size(b + '.mcd'), state: size(b + '.state') };
}

/**
 * Everything the emulator is started with for the game `id`: { game, start, card, state, system }, all paths.
 * Writes the list of discs when the game needs one (whole paths, as the emulator sees them: o.seen, for a PC that
 * runs it through WSL). Throws (refused) for an id that is not in the list.
 */
function resolve(o, id) {
    const lib = (o && o.library) || LIBRARY;
    const game = list(o).filter((g) => g.id === id)[0];
    if (!game) throw refused('That game is no longer there');
    const l = prepare(lib, o && o.as), name = saveName(game);
    let start = game.start ? path.join(game.dir, game.start) : null;
    if (!start) {
        start = path.join(l.lists, name + '.m3u');
        const seen = (o && o.seen) || ((p) => p);
        const text = game.list.map((n) => seen(path.join(game.dir, n))).join('\n') + '\n';
        let have = null;
        try { have = fs.readFileSync(start, 'utf8'); } catch (e) { /* none yet */ }
        if (have !== text) { fs.writeFileSync(start, text); if (o && o.as) { try { fs.chownSync(start, o.as.uid, o.as.gid); } catch (e) { /* readable all the same */ } } }
    }
    return { game, start, card: path.join(l.saves, name + '.mcd'), state: path.join(l.saves, name + '.state'), system: l.bios };
}

/** forgets where a game was left (its state); the memory card stays. true when there was one. */
function forget(o, id) {
    const game = list(o).filter((g) => g.id === id)[0];
    if (!game) return false;
    try { fs.unlinkSync(path.join((o && o.library) || LIBRARY, 'saves', saveName(game) + '.state')); return true; } catch (e) { return false; }
}

/** the BIOS files that are there: [{ name, size }] */
const biosList = (lib) => filesIn(path.join(lib || LIBRARY, 'bios')).filter((f) => f.size === BIOS_SIZE);

/* ---------- what the phone page does ---------- */

/** the games the page saved: [{ name, size, files }] */
function carGames(lib) {
    return foldersIn(path.join(lib, 'games')).map((n) => { const f = filesIn(path.join(lib, 'games', n)); return { name: n, size: total(f), files: f.length }; });
}

/**
 * Why a file of this name, beginning with these bytes, is not taken; null when it is. `withSheet`: it comes with
 * a sheet that describes it (a .cue's .bin tracks are music as often as not, and have no mark at all).
 */
function refuse(name, head, withSheet) {
    const e = ext(name), at = (s, o) => head.length >= o + s.length && head.slice(o, o + s.length).toString('latin1') === s;
    const text = () => head.slice(0, 2048).toString('latin1');
    if (e === '.chd') return at('MComprHD', 0) ? null : 'not a CHD file';
    if (e === '.pbp') return at('\u0000PBP', 0) ? null : 'not a PBP file';
    if (e === '.exe') return at('PS-X EXE', 0) ? null : 'not a PlayStation program (a Windows .exe?)';
    if (e === '.cue') return /FILE\s+.+\s+(BINARY|WAVE|MOTOROLA|MP3)/i.test(text()) || /TRACK\s+\d+/i.test(text()) ? null : 'not a cue sheet';
    if (e === '.m3u' || e === '.ccd' || e === '.toc' || e === '.sbi' || e === '.mds' || e === '.sub') return null;
    if (e === '.iso' || e === '.img' || e === '.bin' || e === '.mdf') {
        if (withSheet) return null;
        const sync = head.length >= 12 && head[0] === 0 && head[11] === 0 && head[1] === 0xff && head[10] === 0xff;
        if (sync || at('CD001', 0x8001) || at('CD001', 0x9319)) return null;
        return 'not a disc as far as can be told: send a .cue with it, or all of the game as one .zip';
    }
    return 'not a file of a PlayStation game';
}

/** a 512 KB .bin is a BIOS, never a disc */
const isBios = (name, size) => size === BIOS_SIZE && /\.(bin|rom)$/i.test(String(name));

/** removes a game the page saved, and where it was left; its memory card stays. false when there is none. */
function removeGame(lib, raw) {
    const name = clean(raw, 80);
    const hit = foldersIn(path.join(lib, 'games')).filter((n) => n.toLowerCase() === String(name).toLowerCase());
    hit.forEach((n) => {
        const dir = path.join(lib, 'games', n);
        let names = [];
        try { names = fs.readdirSync(dir); } catch (e) { /* gone */ }
        names.forEach((f) => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* a folder: never made here */ } });
        fs.rmdirSync(dir);
        ['.state', '.m3u'].forEach((x) => { try { fs.unlinkSync(path.join(lib, x === '.m3u' ? 'lists' : 'saves', clean(n.replace(/_/g, ' ').replace(/\s+/g, ' ').trim(), 80) + x)); } catch (e) { /* none */ } });
    });
    return hit.length > 0;
}

/** what a save that was cut short left behind: half files, and folders with nothing in them */
function sweep(lib) {
    foldersIn(path.join(lib, 'games')).forEach((n) => {
        const dir = path.join(lib, 'games', n);
        let names = [];
        try { names = fs.readdirSync(dir); } catch (e) { return; }
        names.filter((f) => /\.part$/.test(f)).forEach((f) => { try { fs.unlinkSync(path.join(dir, f)); } catch (e) { /* gone */ } });
        try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch (e) { /* in use */ }
    });
    try { fs.readdirSync(path.join(lib, 'bios')).filter((f) => /\.part$/.test(f)).forEach((f) => fs.unlinkSync(path.join(lib, 'bios', f))); } catch (e) { /* none */ }
}

module.exports = {
    APP, OAP_DIR, LIBRARY, MEDIA, BUILT_IN, TAKEN, IS_ZIP, MAX_FILE, RESERVE, MAX_GAMES, IN_GAME, BIOS_SIZE, CARD_SIZE, RUN_AS,
    natural, findApp, runAs, mkdirs, prepare, clean, safeFile, safeGame, shown, filesIn, foldersIn, listed, pick, list, saveName, saves,
    resolve, forget, biosList, carGames, refuse, isBios, removeGame, sweep, refused, ext, base,
};
