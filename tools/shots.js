'use strict';
/**
 * Pictures of the game's screen while it shows its tabs, drawn by the app's own code (app/tabs.js, addpage.js,
 * covers.js, cards.js) and played into the kit's software canvas: no car, no loader, no emulator, no browser.
 *
 *   node tools/shots.js [folder for the pictures = docs] [--covers <a folder of .png covers>]
 *
 * The screen is iDrive 7's, 1920 x 720, as main.js lays it out there: the head unit's own column on the left
 * left black, the page beside it, the four touch buttons under it. The games are made up for the pictures
 * (tools/sample/: their names, and covers drawn for them), and stand in for the list the PS1 game loader gives
 * the app; with --covers, a folder of your own covers, named as those games, is used instead.
 *
 *   tabs-games.png       the shelf, covers on the cards that have one
 *   tabs-games-more.png  further along it, the focus on a card's second button
 *   tabs-no-covers.png   the same games with the setting "Game covers" off: a tile each
 *   tabs-add.png         "Add games": the code to scan, and what came in
 *   tabs-settings.png    the settings
 *
 * What the pictures cannot show is what only a car has: the head unit's own column and its fonts' exact metrics.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { setup, ROOT, KIT } = require('./setup');

setup();
const RT = path.join(KIT, 'kit', 'runtime');
const { Recorder, play, setImage } = require(path.join(RT, 'record'));
const { Canvas } = require(path.join(RT, 'canvas'));
const { HMI7 } = require(path.join(RT, 'display'));
const { Tabs } = require(path.join(ROOT, 'app', 'tabs'));
const { Covers } = require(path.join(ROOT, 'app', 'covers'));
const { cards } = require(path.join(ROOT, 'app', 'cards'));
const { mb } = require(path.join(ROOT, 'app', 'library'));
const addpage = require(path.join(ROOT, 'app', 'addpage'));

const spec = JSON.parse(fs.readFileSync(path.join(ROOT, 'app', 'app.json'), 'utf8'));
const args = process.argv.slice(2), at = args.indexOf('--covers');
const coverDir = at >= 0 ? path.resolve(args[at + 1]) : path.join(__dirname, 'sample', 'covers');
const out = path.resolve(args.filter((a, i) => a.indexOf('--') !== 0 && (at < 0 || i !== at + 1))[0] || path.join(ROOT, 'docs'));
const log = { info() {}, debug() {}, warn(s) { console.log('shots: ' + s); }, error(s) { console.log('shots: ' + s); } };

/* ---------- the games, as the PS1 game loader would list them: made up ---------- */
// [name, megabytes, where: car | usb | own, discs, what is kept: s a place to carry on from, m a memory card, l played last]
const GAMES = JSON.parse(fs.readFileSync(path.join(__dirname, 'sample', 'games.json'), 'utf8'));
const pictures = fs.readdirSync(coverDir).filter((f) => /\.png$/i.test(f));
const lib = {
    free: 21.4 * 1073741824,
    games: GAMES.map((g) => {
        const id = (g[2] === 'usb' ? 'usb/STICK/ps1/' : g[2] + '/') + g[0], art = pictures.filter((f) => f.slice(0, -4).toLowerCase() === g[0].toLowerCase())[0];
        // (a cover as the page sends it is as small as a card shows it; the sample's one bigger picture stands for one a stick brought)
        return { id, title: g[0].replace(/\s*\([^)]*\)/g, ''), where: g[2], discs: g[3], size: g[1] * 1048576, state: /s/.test(g[4]), card: /m/.test(g[4]),
            cover: art && g[2] !== 'usb' ? 'cover:' + art : null, art: art && g[2] === 'usb' ? 'art:' + art : null };
    }).sort((a, b) => (a.title.toLowerCase() < b.title.toLowerCase() ? -1 : 1)),
};
const last = lib.games.find((g) => g.title === GAMES.find((q) => /l/.test(q[4]))[0].replace(/\s*\([^)]*\)/g, ''));

/* ---------- the app's settings, as they start ---------- */
const values = {};
spec.settings.forEach((s) => { values[s.key] = s.default; });
const settings = {
    schema: spec.settings, get: (k) => values[k], set: (k, v) => { values[k] = v; }, shown: (s) => !s.hidden,
    display: (k) => { const s = spec.settings.find((q) => q.key === k), o = (s.options || []).find((q) => q[0] === values[k]); return o ? o[1] : String(values[k]); },
};

/* ---------- the screen, as main.js puts it together (tabsFrame) ---------- */
const covers = new Covers({ setImage, log, read: (what) => new Promise((resolve, reject) => fs.readFile(path.join(coverDir, what.replace(/^(cover|art):/, '')), (e, b) => (e ? reject(e) : resolve(b)))) });
// (the game played last is in the emulator: of its two discs the first is in)
const card = cards({ resume: () => true, live: (g) => g === last, disc: (g) => (g === last && g.discs > 1 ? { disc: 0, discs: g.discs } : null) });
let phone = { step: 'off', page: null };
const tabs = new Tabs({
    name: spec.title, accent: '#2a5bd7', games: () => lib.games, current: () => last, settings,
    about: card.about, actions: card.actions, cover: (g) => (values.covers !== false ? covers.id(g) : 0), frame: () => covers.frame(),
    empty: ['Send them from a phone: the tab "Add games".', 'Or put them in a folder "ps1" on a USB stick.'],
    words: { ok: 'A', tabs: 'LB and RB', noPad: 'BACK: the menu. Games want a USB gamepad' },
    addHints: ['A game\'s cover is found by its name, or picked on the phone', 'USB stick: a .png named like its game is its cover'],
    drawAdd: (r, x, y, k, w, h) => addpage.draw(r, x, y, k, w, h, { wait: false, state: phone, joined: true, words: {
        loader: 'PS1 game loader', size: mb,
        steps: ['Scan the code and pick a game: a .zip, .chd or .pbp, or a .cue with its .bin files', 'Keep the phone\'s page open until it says the game is in the car: a disc takes minutes'],
        idle: ['Room for ' + mb(lib.free) + ' more. A console BIOS file (512 KB) is sent the same way; most games run without.'],
    } }),
});
/** the head unit's own bar buttons, where the kit says they are (display.js: buttons) */
function buttons() {
    const m = new Recorder(1, 1);
    let x = HMI7.btn.x;
    return spec.screens.find((s) => s.name === 'GAME').buttons.map((b) => { const w = Math.round(m.textWidth(b[1], HMI7.btn.size, { font: 'label' }) * HMI7.btn.k) + HMI7.btn.pad, q = { x, w }; x += w; return q; });
}
function frame(info) {
    const W = HMI7.screen.w, H = HMI7.screen.h, r = new Recorder(W, H), bar = buttons(), top = HMI7.barTop + 10, end = bar[bar.length - 1].x + bar[bar.length - 1].w;
    r.fillRect(HMI7.left, 0, W - HMI7.left, H, '#000000');
    tabs.draw(r, HMI7.left, 0, 1, W - HMI7.left, HMI7.barTop - 8, Object.assign({ status: lib.games.length + ' games \u00b7 room for ' + mb(lib.free), pad: 'Xbox pad' }, info));
    tabs.drawBar(r, bar.map((b) => ({ x: b.x + 6, y: top, w: b.w - 12, h: H - top - 10, lit: false })), { x: end + 36, y: top, w: W - end - 76 });
    return r;
}
/** drawn until every cover the page asks for is there, then saved */
function shot(name, info) {
    return new Promise((resolve) => {
        const again = () => {
            const rev = covers.rev, r = frame(info);
            if (covers.busy || covers.queue.length || covers.rev !== rev) return setTimeout(again, 20);
            const cv = new Canvas(HMI7.screen.w, HMI7.screen.h);
            cv.clear([0, 0, 0, 255]);
            play(r.words(), cv);
            fs.writeFileSync(path.join(out, name), cv.png());
            console.log('shots: ' + path.relative(ROOT, path.join(out, name)));
            resolve();
        };
        again();
    });
}

(async () => {
    if (!fs.existsSync(out)) fs.mkdirSync(out);
    tabs.open('games');
    await shot('tabs-games.png');
    tabs.input({ turn: 3 }); tabs.input({ push: 'S' });
    await shot('tabs-games-more.png');
    values.covers = false;
    tabs.input({ turn: -3 });
    await shot('tabs-no-covers.png', { pad: null });
    values.covers = true;
    tabs.input({ tab: 1 });
    const url = 'http://192.168.50.1:8495/3f9c1e7ab2d04c55aa01/';
    phone = { step: 'open', page: { open: true, url, nets: [{ kind: 'joined', name: 'wlan0', url }], receiving: { name: 'Icefall Express (USA).chd', got: 371 * 1048576, size: 602 * 1048576 }, saved: [
        { name: 'Harbor Regatta (USA)', size: 455 * 1048576, files: 2, cover: true }, { name: 'Garage Demo 3', size: 3 * 1048576, files: 1, cover: false }] } };
    await shot('tabs-add.png');
    tabs.input({ tab: 1 }); tabs.input({ press: true }); tabs.input({ turn: 8 });
    await shot('tabs-settings.png');
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
