'use strict';

// PS1 app and PS1 game loader: the packets between the app and the emulator (corelink.js), how big the picture is
// drawn (picture.js), the Xbox pad as the PlayStation's (pad.js), the iDrive controller (controls.js), the tabs of
// the game's screen (tabs.js), the QR code (qr.js); the loader's games (games.js: its library, USB sticks, what it
// takes and refuses), zips (unzip.js), the page a phone sends games through, and the service from the app's
// request to a game running: with a stand-in for the emulator (test/fake-core.js), for the head unit's firewall
// program (test/fake-nft.js), for the program that reads a gamepad (test/fake-usbpipe.js) and the one that plays
// sound (test/fake-sound.js). Then the emulator itself, where this computer can run it (Linux, or Windows with
// WSL): its self-check, and the test program Pad Test played through the loader. Last the MGU Store's view of
// this repository: mgu-repo.json and the committed package in store/.
// No SDK, head unit, game or BIOS needed; runs on Node 8 (the head unit's) as on a current one:
//   node test/run.js        (npm test; npm run test:node8 for Node 8)

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const http = require('http');
const { spawnSync } = require('child_process');
const ROOT = path.join(__dirname, '..');
const STAND_IN = path.join(ROOT, 'test', 'fake-core.js');
process.env.PS1_CORE = STAND_IN;        // (loader/core.js: the stand-in is the emulator until the last part)

const link = require(path.join(ROOT, 'app/corelink'));
const PAD = link.PAD;
const picture = require(path.join(ROOT, 'app/picture'));
const { Pad, XPAD, toPs1, stick, wantsOut, TRIGGER, REST } = require(path.join(ROOT, 'app/pad'));
const { Controls, TAP, GAP } = require(path.join(ROOT, 'app/controls'));
const { Tabs } = require(path.join(ROOT, 'app/tabs'));
const { qr } = require(path.join(ROOT, 'app/qr'));
const { Phone } = require(path.join(ROOT, 'app/phone'));
const { Library, ask } = require(path.join(ROOT, 'app/library'));
const { Game } = require(path.join(ROOT, 'app/game'));
const { Sound } = require(path.join(ROOT, 'app/sound'));
const { unpack } = require(path.join(ROOT, 'tools/tar'));
const loader = { games: require(path.join(ROOT, 'loader/games')), nft: require(path.join(ROOT, 'loader/nft')), service: require(path.join(ROOT, 'loader/service')),
    pad: require(path.join(ROOT, 'loader/pad')), page: require(path.join(ROOT, 'loader/page')), sound: require(path.join(ROOT, 'loader/sound')),
    unzip: require(path.join(ROOT, 'loader/unzip')), core: require(path.join(ROOT, 'loader/core')) };

let failed = 0;
const check = async (name, fn) => {
    try { await fn(); console.log('ok   ' + name); } catch (e) { failed++; console.log('FAIL ' + name + '\n     ' + (process.env.TEST_VERBOSE ? String(e && e.stack) : String(e && e.message).split('\n')[0])); }
};
const log = { info() {}, debug() {}, warn() {}, error(s, e) { console.log('     ' + s + ' ' + ((e && e.message) || '')); } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (what, fn, tries) => { for (let i = 0; i < (tries || 160); i++) { if (fn()) return; await sleep(50); } throw new Error('never: ' + what); };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ps1-test-'));
// (Windows has pipes of this kind of name where other systems have socket files)
const sock = (name) => (process.platform === 'win32' ? '\\\\.\\pipe\\ps1-test-' + process.pid + '-' + name : path.join(tmp, name + '.sock'));
const mkdirs = (d) => loader.games.mkdirs(d);
const put = (file, data) => { mkdirs(path.dirname(file)); fs.writeFileSync(file, data); return file; };
const lines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) : []);
const rmrf = (d) => { try { fs.readdirSync(d).forEach((f) => { const p = path.join(d, f); if (fs.lstatSync(p).isDirectory()) rmrf(p); else fs.unlinkSync(p); }); fs.rmdirSync(d); } catch (e) { /* in use: the system clears its temporary folder */ } };

const CUE = (bin) => 'FILE "' + bin + '" BINARY\n  TRACK 01 MODE2/2352\n    INDEX 01 00:00:00\n';
const CHD = Buffer.concat([Buffer.from('MComprHD'), Buffer.alloc(120, 7)]);
/** the first bytes of a disc as it is read raw: the mark every sector begins with */
const RAW = Buffer.concat([Buffer.from([0, 255, 255, 255, 255, 255, 255, 255, 255, 255, 255, 0]), Buffer.alloc(4084, 1)]);
const BUILT_IN = path.join(ROOT, 'loader', 'games');

/** A .zip of these files, as zip programs write one: [{ name, data, store: true (not deflated), says: a size to claim, flags, method }] */
const zipOf = (files) => {
    const locals = [], centrals = [];
    let at = 0;
    files.forEach((f) => {
        const name = Buffer.from(f.name, 'utf8'), packed = f.store ? f.data : zlib.deflateRawSync(f.data);
        const method = f.method !== undefined ? f.method : f.store ? 0 : 8, size = f.says !== undefined ? f.says : f.data.length, flags = (f.flags || 0) | 0x800;
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(flags, 6); local.writeUInt16LE(method, 8);
        local.writeUInt32LE(packed.length, 18); local.writeUInt32LE(size, 22); local.writeUInt16LE(name.length, 26);
        const central = Buffer.alloc(46);
        central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(flags, 8); central.writeUInt16LE(method, 10);
        central.writeUInt32LE(packed.length, 20); central.writeUInt32LE(size, 24); central.writeUInt16LE(name.length, 28); central.writeUInt32LE(at, 42);
        locals.push(local, name, packed);
        centrals.push(central, name);
        at += 30 + name.length + packed.length;
    });
    const dir = Buffer.concat(centrals), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16);
    return Buffer.concat(locals.concat([dir, end]));
};

(async () => {
    /* ---------- the packets between the app and the emulator ---------- */
    await check('packets: whatever the size of the pieces they arrive in, every packet comes out whole and in order', () => {
        const frame = (seq, fill) => { const b = Buffer.alloc(8 + 16 * 8 * 4, fill); b.writeUInt16LE(16, 0); b.writeUInt16LE(8, 2); b.writeUInt32LE(seq, 4); return b; };
        const sent = [['h', Buffer.from('{"proto":1}')], ['f', frame(1, 11)], ['a', Buffer.alloc(2940, 3)], ['t', Buffer.alloc(0)], ['f', frame(2, 22)], ['f', frame(3, 33)], ['e', Buffer.from('{"why":"quit"}')]];
        const stream = Buffer.concat(sent.map((p) => link.packet(p[0], p[1])));
        [1, 7, 4096, stream.length].forEach((piece) => {
            const got = [];
            const r = new link.Reader((type, p) => got.push([type, Buffer.from(p)]), () => { throw new Error('refused'); });
            for (let i = 0; i < stream.length; i += piece) r.push(stream.slice(i, i + piece));
            assert.strictEqual(got.length, sent.length, 'in pieces of ' + piece);
            got.forEach((g, i) => assert(g[0] === sent[i][0] && g[1].equals(sent[i][1]), 'packet ' + i + ' in pieces of ' + piece));
        });
        assert.deepStrictEqual(link.json(Buffer.from('{"a":1}')), { a: 1 });
        assert.strictEqual(link.json(Buffer.from('{"a":')), null);
    });
    await check('packets: a picture stays as it arrived until the picture after the next begins (two buffers a size, no new memory a picture)', () => {
        const pics = [];
        const r = new link.Reader((type, p) => pics.push(p));
        const pic = (fill) => link.packet('f', Buffer.alloc(8 + 64, fill));
        r.push(pic(1)); r.push(pic(2));
        assert(pics[0] !== pics[1] && pics[0][8] === 1 && pics[1][8] === 2, 'the first picture was written over by the second');
        r.push(pic(3));
        assert(pics[2] === pics[0] && pics[1][8] === 2 && pics[2][8] === 3, 'the third picture is not in the first one\'s memory');
    });
    await check('packets: what cannot be a packet of the emulator\'s ends it once, and nothing after it is taken', () => {
        const got = [], bad = [];
        const r = new link.Reader((t) => got.push(t), (why) => bad.push(why));
        r.push(link.packet('h', Buffer.from('{}')));
        const huge = Buffer.alloc(5); huge[0] = 0x66; huge.writeUInt32LE(link.MAX + 1, 1);
        r.push(huge);
        r.push(link.packet('g', Buffer.from('{}')));
        assert.deepStrictEqual([got, bad.length], [['h'], 1]);
        const r2 = new link.Reader((t) => got.push(t), (why) => bad.push(why));
        r2.push(Buffer.from('HTTP/1.1 400 Bad Request\r\n'));
        assert.strictEqual(bad.length, 2, 'text is no packet');
    });
    await check('packets: the gamepad is port, kind, sixteen buttons in the emulator\'s order and four signed sticks', () => {
        const b = link.pad(0, 2, PAD.CROSS | PAD.R3, 32767, -32768, -1, 256);
        assert.strictEqual(b.toString('hex'), '500c0000000002' + '0180' + 'ff7f' + '0080' + 'ffff' + '0001');
        assert.deepStrictEqual([PAD.CROSS, PAD.SQUARE, PAD.SELECT, PAD.START, PAD.UP, PAD.DOWN, PAD.LEFT, PAD.RIGHT, PAD.CIRCLE, PAD.TRIANGLE, PAD.L1, PAD.R1, PAD.L2, PAD.R2, PAD.L3, PAD.R3],
            [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((n) => 1 << n), 'libretro\'s order of a pad\'s buttons');
        assert.strictEqual(link.byte('R', 1).toString('hex'), '520100000001');
        assert.strictEqual(link.text('V', 'a=b').toString('hex'), '5603000000613d62');
    });

    /* ---------- the picture's size ---------- */
    await check('picture: three screen pixels to each of a TV\'s 240 lines, and as wide as the setting says: 960, 1152, 1280 or all the room', () => {
        const room = { w: 1836, h: 720 };
        const sizes = (pic) => picture.MODES.map((m) => { const s = picture.size(pic, room, m); return s.w + 'x' + s.h; });
        assert.deepStrictEqual(picture.MODES, ['tv', 'wide', 'wider', 'full']);
        assert.deepStrictEqual(sizes({ w: 320, h: 240 }), ['960x720', '1152x720', '1280x720', '1836x720']);
        // (a game's width says nothing of its shape: 256, 368, 512 and 640 pixels are all one TV screen wide)
        [256, 368, 512, 640].forEach((w) => assert.deepStrictEqual(sizes({ w, h: 240 }), ['960x720', '1152x720', '1280x720', '1836x720'], w + ' wide'));
        assert.deepStrictEqual(sizes({ w: 640, h: 480 }), ['960x720', '1152x720', '1280x720', '1836x720'], 'both of a TV\'s fields: the same 240 lines');
        assert.deepStrictEqual(sizes({ w: 320, h: 256 }), ['960x720', '1152x720', '1280x720', '1836x720'], 'a European game: all of the height');
        assert.deepStrictEqual(picture.size({ w: 320, h: 240 }, { w: 1000, h: 720 }, 'wider'), { w: 1000, h: 720 }, 'never wider than there is room');
        assert.deepStrictEqual(picture.size({ w: 320, h: 240 }, { w: 1836, h: 720 }, 'nonsense'), { w: 960, h: 720 }, 'a setting that is none: a TV\'s shape');
        assert.deepStrictEqual(picture.size({ w: 0, h: 0 }, room, 'tv'), { w: 0, h: 0 }, 'no picture yet');
        // beside a panel when there is room for one, else in the middle of what the head unit leaves
        assert.deepStrictEqual(picture.across(960, 1920, 84, 84, true), { x: 960, side: true });
        assert.deepStrictEqual(picture.across(1280, 1920, 84, 84, true), { x: 84 + 278, side: false });
        assert.deepStrictEqual(picture.across(960, 1920, 84, 84, false), { x: 84 + 438, side: false });
        assert.deepStrictEqual(picture.across(1836, 1920, 84, 84, true), { x: 84, side: false });
    });

    /* ---------- the Xbox pad as the PlayStation's ---------- */
    await check('gamepad: every button of an Xbox pad is the PlayStation button in its place; the triggers are L2 and R2 from a third of the way', () => {
        const pairs = [[XPAD.A, PAD.CROSS], [XPAD.B, PAD.CIRCLE], [XPAD.X, PAD.SQUARE], [XPAD.Y, PAD.TRIANGLE], [XPAD.L, PAD.L1], [XPAD.R, PAD.R1], [XPAD.START, PAD.START], [XPAD.SELECT, PAD.SELECT],
            [XPAD.UP, PAD.UP], [XPAD.DOWN, PAD.DOWN], [XPAD.LEFT, PAD.LEFT], [XPAD.RIGHT, PAD.RIGHT], [XPAD.LS, PAD.L3], [XPAD.RS, PAD.R3]];
        pairs.forEach((p) => assert.strictEqual(toPs1(p[0], 0, 0), p[1], 'button ' + p[0].toString(16)));
        assert.strictEqual(toPs1(pairs.reduce((m, p) => m | p[0], 0) & ~(XPAD.LS | XPAD.RS), 255, 255), 0xffff & ~(PAD.L3 | PAD.R3), 'all of them at once');
        assert.deepStrictEqual([toPs1(0, TRIGGER - 1, 0), toPs1(0, TRIGGER, 0), toPs1(0, 0, TRIGGER), toPs1(0, 255, 255)], [0, PAD.L2, PAD.R2, PAD.L2 | PAD.R2]);
        // the way out of a game: both sticks pressed in (which are not L3 and R3 then), or the Xbox button (which is no PlayStation button)
        assert.strictEqual(toPs1(XPAD.LS | XPAD.RS | XPAD.A, 0, 0), PAD.CROSS);
        assert.strictEqual(toPs1(XPAD.GUIDE, 0, 0), 0);
        assert.deepStrictEqual([wantsOut(XPAD.LS), wantsOut(XPAD.RS), wantsOut(XPAD.LS | XPAD.RS), wantsOut(XPAD.GUIDE), wantsOut(XPAD.A | XPAD.START)], [false, false, true, true, false]);
    });
    await check('gamepad: a stick is the emulator\'s from end to end, down the greater number, and still in its middle while it rests there', () => {
        assert.deepStrictEqual(stick(0, 0), [0, 0]);
        assert.deepStrictEqual(stick(REST - 5, 5), [0, 0], 'a stick that does not quite rest in its middle');
        assert.deepStrictEqual(stick(127, 0), [32766, 0]);
        assert.deepStrictEqual(stick(0, 127), [0, -32766], 'up is the smaller number for a PlayStation');
        assert.deepStrictEqual(stick(-128, -128), [-32768, 32767]);
        assert.deepStrictEqual(stick(64, -32), [16512, 8256]);
    });
    await check('gamepad: as a DualShock the sticks are sticks; as a pad of the first kind the left stick is the D-pad', () => {
        let digital = false, changes = 0;
        const own = [];
        const p = new Pad({ log, digital: () => digital, onChange: () => changes++, onButtons: (b) => own.push(b) });
        const word = { buttons: XPAD.RIGHT | XPAD.X, state: { b: XPAD.X, lx: 117, ly: 0, rx: 0, ry: -100, lt: 0, rt: 200 } };
        p._take(word);
        assert.deepStrictEqual([p.mask, p.lx, p.ly, p.rx, p.ry], [PAD.SQUARE | PAD.R2, 117 * 258, 0, 0, 25800]);
        assert.deepStrictEqual([changes, own], [1, [XPAD.RIGHT | XPAD.X]], 'the pad\'s own buttons, for the tabs, have the stick as the D-pad');
        p._take(word);
        assert.strictEqual(changes, 1, 'told again though nothing changed');
        digital = true;
        p.again();
        assert.deepStrictEqual([p.mask, p.lx, p.ly, p.rx, p.ry, changes], [PAD.SQUARE | PAD.RIGHT | PAD.R2, 0, 0, 0, 0, 2]);
        p._take(null);
        assert.deepStrictEqual([p.mask, changes, own], [0, 3, [XPAD.RIGHT | XPAD.X, 0]], 'a pad that is gone lets go of everything');
    });

    /* ---------- the iDrive controller ---------- */
    const ctlMsg = (push, defl, pos) => ({ frontRotaryEncoderPushButton: push, frontRotaryEncoderDeflection: defl, frontRotaryEncoderOperation: pos });
    await check('controls: a push holds the D-pad, a press Cross (or the setting\'s button); a click of the knob is one tap of Circle or Start', () => {
        let press = 'cross';
        const c = new Controls({ log, press: () => press, turnR: () => 'circle', turnL: () => 'start' });
        assert.strictEqual(c.mask(), 0, 'buttons before a game runs');
        c.enable(true);
        c.raw(ctlMsg(0, 0, 100));
        assert.strictEqual(c.mask(), 0);
        c.raw(ctlMsg(0, 1, 100));
        assert.strictEqual(c.mask(), PAD.UP);
        c.raw(ctlMsg(1, 4, 100));
        assert.strictEqual(c.mask(), PAD.RIGHT | PAD.CROSS);
        press = 'triangle';
        assert.strictEqual(c.mask(), PAD.RIGHT | PAD.TRIANGLE, 'the setting is asked each frame');
        c.raw(ctlMsg(0, 0, 100));
        c.mask(); c.mask();
        assert.strictEqual(c.mask(), 0, 'let go');
        // two clicks to the right: two taps of Circle, with a gap; one to the left: Start
        c.raw(ctlMsg(0, 0, 102));
        const seen = [];
        for (let i = 0; i < 2 * (TAP + GAP) + 2; i++) seen.push(c.mask() & PAD.CIRCLE ? 1 : 0);
        assert.strictEqual(seen.join(''), '1'.repeat(TAP) + '0'.repeat(GAP) + '1'.repeat(TAP) + '0'.repeat(GAP + 2));
        c.raw(ctlMsg(0, 0, 101));
        assert.strictEqual(c.mask(), PAD.START);
    });
    await check('controls: a touch button taps its button; a gamepad\'s buttons are the game\'s at once; left with right is neither', () => {
        let t = 1e6;
        const c = new Controls({ log, now: () => t });
        assert.strictEqual(c.bar('BTN_START'), false, 'a tap while no game runs and no tabs show');
        c.enable(true);
        assert(c.bar('BTN_START') && c.bar('BTN_SELECT') && !c.bar('BTN_NONE'));
        assert.strictEqual(c.mask(), PAD.START | PAD.SELECT);
        assert(c.lit('BTN_START') > 0.9 && c.lit('BTN_CROSS') === 0);
        t += 300;
        assert.strictEqual(c.lit('BTN_START'), 0, 'the button\'s picture fades');
        for (let i = 0; i < TAP + GAP; i++) c.mask();
        c.setExternal(PAD.SQUARE | PAD.LEFT);
        assert.strictEqual(c.peek(), PAD.SQUARE | PAD.LEFT, 'between two frames');
        c.setExternal(PAD.LEFT | PAD.RIGHT | PAD.UP);
        assert.strictEqual(c.mask(), PAD.UP);
        c.enable(false);
        assert.deepStrictEqual([c.mask(), c.peek()], [0, 0], 'everything is let go when the game stops');
    });
    await check('controls: while the tabs show, the controller and the four touch buttons steer them; the press that chose a game is not the game\'s until it was let go', () => {
        const nav = [];
        const c = new Controls({ log, nav: (ev) => nav.push(JSON.stringify(ev)) });
        c.navigate(true);
        c.raw(ctlMsg(0, 0, 10));
        c.raw(ctlMsg(0, 7, 12));
        c.raw(ctlMsg(0, 0, 11));
        ['BTN_START', 'BTN_CIRCLE', 'BTN_CROSS', 'BTN_SELECT'].forEach((b) => c.bar(b));
        c.raw(ctlMsg(1, 0, 11));
        assert.deepStrictEqual(nav, ['{"turn":2}', '{"push":"S"}', '{"turn":-1}', '{"push":"N"}', '{"push":"S"}', '{"press":true}', '{"tab":1}', '{"press":true}']);
        c.setExternal(PAD.CROSS);
        c.enable(true);                                 // (that press, and the gamepad's A, chose a game)
        assert.strictEqual(c.mask(), 0, 'the choosing press reached the game');
        c.raw(ctlMsg(0, 0, 11));
        c.setExternal(0);
        c.raw(ctlMsg(1, 0, 11));
        c.setExternal(PAD.CROSS | PAD.L1);
        assert.strictEqual(c.mask(), PAD.CROSS | PAD.L1, 'pressed again, it is the game\'s');
        assert.strictEqual(nav.length, 8, 'the tabs were steered while a game ran');
    });

    /* ---------- the tabs ---------- */
    const recorder = () => { const calls = []; const f = (n, w) => function () { calls.push([n].concat(Array.prototype.slice.call(arguments))); return w; };
        return { calls, text: f('text', 120), textWidth: f('textWidth', 120), roundRect: f('roundRect'), strokeRoundRect: f('strokeRoundRect'), fillRect: f('fillRect'), circle: f('circle') }; };
    await check('tabs: the games under the one played last; a press plays one where it was left, "Start over" beside it from its beginning, a third button changes the disc', () => {
        const g1 = { id: 'car/A', title: 'Alpha', note: 'in the car', state: true }, g2 = { id: 'car/B', title: 'Beta', note: 'USB stick, 2 discs' };
        const played = [], extra = [];
        let discs = null;
        const tabs = new Tabs({ games: () => [g1, g2], current: () => g2, onPlay: (g, fresh) => played.push(g.id + (fresh ? ' fresh' : '')), extra: (g) => (g === g2 ? discs : null), onExtra: (g) => extra.push(g.id), empty: () => ['No games yet', 'why'] });
        tabs.open('games');
        assert.deepStrictEqual(tabs.rows().map((r) => r.game.id + (r.last ? ' last' : '')), ['car/B last', 'car/A', 'car/B']);
        tabs.input({ press: true });
        tabs.input({ turn: 1 }); tabs.input({ push: 'E' }); tabs.input({ press: true });
        tabs.input({ push: 'E' }); tabs.input({ push: 'E' }); tabs.input({ press: true });
        assert.deepStrictEqual(played, ['car/B', 'car/A fresh', 'car/A fresh'], 'without a third button the focus stops at "Start over"');
        discs = 'Disc 1 of 2';
        tabs.input({ push: 'N' }); tabs.input({ push: 'E' }); tabs.input({ push: 'E' }); tabs.input({ press: true }); tabs.input({ press: true });
        assert.deepStrictEqual([extra, tabs.sub], [['car/B', 'car/B'], 2], 'the third button, and the focus stays on it');
        const r = recorder();
        tabs.draw(r, 100, 0, 1, 500, { notice: 'a notice' });
        const texts = r.calls.filter((c) => c[0] === 'text').map((c) => c[1]);
        ['Games', 'Add games', 'Settings', 'Alpha', 'Beta', 'Disc 1 of 2', 'Start over', 'Continue', 'in the car', 'a notice'].forEach((t) => assert(texts.indexOf(t) >= 0, '"' + t + '" is not drawn: ' + texts.join(' | ')));
    });
    await check('tabs: along the tabs and into a page; a setting is a switch or one value of several; no games says why', () => {
        const values = { sound: true, width: 'tv' };
        const schema = [{ key: 'sound', type: 'bool', label: 'Sound' }, { key: 'width', type: 'choice', label: 'Picture width', options: [['tv', 'TV'], ['wide', 'Wide'], ['full', 'Full']] }, { key: 'secret', type: 'bool', label: 'Hidden', hidden: true }];
        const settings = { schema, get: (k) => values[k], set: (k, v) => { values[k] = v; return v; } };
        const seen = [];
        const tabs = new Tabs({ games: () => [], settings, onTab: (n) => seen.push(n), empty: () => ['No games yet', 'Open "Add games" and scan the code'], drawAdd: (r) => r.text('the code') });
        tabs.open('games');
        assert.strictEqual(tabs.zone, 'tabs', 'no rows: the focus is on the tabs');
        let r = recorder();
        tabs.draw(r, 0, 0, 1, 500);
        assert(r.calls.some((c) => c[1] === 'No games yet') && r.calls.some((c) => c[1] === 'Open "Add games" and scan the code'));
        tabs.input({ push: 'E' });
        r = recorder();
        tabs.draw(r, 0, 0, 1, 500);
        assert(r.calls.some((c) => c[1] === 'the code'), 'the page of the code is main.js\'s to draw');
        tabs.input({ tab: 1 });
        assert.deepStrictEqual([seen, tabs.rows().map((row) => row.item.key)], [['add', 'settings'], ['sound', 'width']]);
        tabs.input({ press: true });                    // into the page
        tabs.input({ press: true });                    // the switch
        tabs.input({ push: 'S' }); tabs.input({ press: true }); tabs.input({ push: 'E' }); tabs.input({ push: 'E' });
        assert.deepStrictEqual(values, { sound: false, width: 'full' }, 'a push stops at the last value');
        tabs.input({ press: true });
        assert.strictEqual(values.width, 'tv', 'a press goes round');
        r = recorder();
        tabs.draw(r, 0, 0, 1, 500);
        assert(r.calls.some((c) => c[1] === 'Picture width') && !r.calls.some((c) => c[1] === 'Hidden'));
        tabs.input({ tab: 1 });
        assert.strictEqual(tabs.name, 'games', 'past the last tab is the first');
    });

    /* ---------- the code a phone scans ---------- */
    await check('phone: a QR code is, module for module, what a reference encoder makes of the same text', () => {
        // (from python-qrcode: byte mode, level L, the mask named; rows from the top, 8 modules a byte)
        const known = [
            ['A', 1, 0, 'fe5bfc13906eb6bb74a5dba2aec10507faafe01b00eff6258411979a22b1844368aa804aabfaddf05fb8bad76dd311aeb22305046feeab80'],
            ['http://172.16.222.97:8493/0123456789abcdef0123', 3, 6, 'fe9e4bfc1334d06e8becbb741ae5dba521aec1167107faaaafe016c100da726a0dea5ce5bacde82828f6b3143d9360f063b56d8d7f61bb1a6125ca6db505c1ceafbfe55fc38bf945cf6036ff006dc463f8f5eb10410910ba933f85d6e88b6e895c270517665fed7aec00'],
        ];
        known.forEach((k) => {
            const q = qr(k[0], { mask: k[2] });
            assert(q.version === k[1] && q.size === 17 + 4 * k[1] && q.modules.length === q.size * q.size, 'version ' + q.version + ' for ' + k[0].slice(0, 20));
            const bytes = Buffer.alloc(Math.ceil(q.modules.length / 8));
            q.modules.forEach((d, i) => { if (d) bytes[i >> 3] |= 0x80 >> (i & 7); });
            assert.strictEqual(bytes.toString('hex'), k[3], 'the code of ' + k[0].slice(0, 30));
        });
        assert.strictEqual(qr('http://172.16.222.97:' + loader.service.PORT + '/0123456789abcdef0123/').version, 3, 'the page\'s address is a small code');
    });

    /* ---------- the loader's games ---------- */
    const lib = path.join(tmp, 'library'), media = path.join(tmp, 'media'), where = { library: lib, media, builtIn: BUILT_IN };
    const G = loader.games;
    await check('games: a name is made safe; a file is taken by what it begins with, and a bare .bin only with a sheet that describes it', () => {
        assert.strictEqual(G.safeFile('../../Final Fantasy VII (Disc 1).BIN'), 'Final Fantasy VII (Disc 1).bin');
        assert.strictEqual(G.safeFile('C:\\games\\Wipeout <2097>.cue'), 'Wipeout _2097_.cue');
        assert.deepStrictEqual([G.safeFile('notes.txt'), G.safeFile('game.zip'), G.safeFile('...'), G.safeFile('.cue')], [null, null, null, null]);
        assert.deepStrictEqual([G.safeGame('Crash Bandicoot (USA).zip'), G.safeGame('Gran Turismo 2.cue'), G.safeGame('../x/My Game'), G.safeGame('???')], ['Crash Bandicoot (USA)', 'Gran Turismo 2', 'My Game', null]);
        const no = (name, head, sheet) => G.refuse(name, head, sheet);
        assert.strictEqual(no('a.cue', Buffer.from(CUE('a.bin'))), null);
        assert(/not a cue sheet/.test(no('a.cue', Buffer.from('hello'))));
        assert.deepStrictEqual([no('a.chd', CHD), no('a.pbp', Buffer.from('\u0000PBP\u0000\u0000\u0001\u0000')), no('a.exe', Buffer.from('PS-X EXE\u0000\u0000')), no('a.m3u', Buffer.from('a.chd\n'))], [null, null, null, null]);
        assert(/not a CHD/.test(no('a.chd', RAW)) && /Windows/.test(no('setup.exe', Buffer.from('MZ\u0090\u0000'))) && /not a PBP/.test(no('a.pbp', CHD)));
        assert.strictEqual(no('track.bin', Buffer.alloc(4096, 9), true), null, 'a music track of a disc with a sheet has no mark');
        assert(/send a \.cue with it/.test(no('track.bin', Buffer.alloc(4096, 9), false)));
        assert.strictEqual(no('disc.bin', RAW, false), null, 'a disc read raw begins with its mark');
        const iso = Buffer.alloc(0x8006); iso.write('CD001', 0x8001, 'latin1');
        assert.strictEqual(no('disc.iso', iso, false), null);
        assert(/not a file of a PlayStation game/.test(no('a.txt', RAW)));
        assert.deepStrictEqual([G.isBios('scph1001.bin', 524288), G.isBios('SCPH5501.BIN', 524288), G.isBios('scph1001.bin', 524289), G.isBios('game.cue', 524288)], [true, true, false, false]);
        assert(G.natural('Disc 2', 'Disc 10') < 0 && G.natural('disc 10', 'Disc 2') > 0 && G.natural('a', 'a') === 0);
    });
    await check('games: the loader\'s own folder, a USB stick\'s folder "ps1" and the test program that came with it, each game with its discs', () => {
        put(path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.cue'), CUE('Alpha Quest.bin'));
        put(path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.bin'), RAW);
        ['Two Discs (Disc 10).chd', 'Two Discs (Disc 2).chd', 'Two Discs (Disc 1).chd'].forEach((n) => put(path.join(lib, 'games', 'Two Discs', n), CHD));
        put(path.join(lib, 'games', 'Listed', 'Listed.m3u'), '# the discs\nb.chd\na.chd\n');
        ['a.chd', 'b.chd'].forEach((n) => put(path.join(lib, 'games', 'Listed', n), CHD));
        mkdirs(path.join(lib, 'games', 'Empty'));
        put(path.join(lib, 'games', 'Only notes', 'readme.txt'), 'nothing to play');
        put(path.join(media, 'STICK', 'PS1', 'Loose_Game.chd'), CHD);
        put(path.join(media, 'STICK', 'PS1', 'Sheet Game.cue'), CUE('Sheet Game.bin'));
        put(path.join(media, 'STICK', 'PS1', 'Sheet Game.bin'), RAW);
        put(path.join(media, 'STICK', 'PS1', 'Folder Game', 'fg.cue'), CUE('fg (Track 1).bin'));
        put(path.join(media, 'STICK', 'PS1', 'Folder Game', 'fg (Track 1).bin'), RAW);
        put(path.join(media, 'STICK', 'PS1', 'Folder Game', 'fg (Track 2).bin'), Buffer.alloc(3000, 5));
        put(path.join(media, 'STICK', 'music', 'Not here.chd'), CHD);
        put(path.join(media, 'OTHER', 'photos', 'x.chd'), CHD);
        const list = G.list(where);
        assert.deepStrictEqual(list.map((g) => [g.id, g.name, g.where, g.discs]), [
            ['car/Alpha Quest', 'Alpha Quest', 'car', 1], ['car/Listed', 'Listed', 'car', 2], ['car/Two Discs', 'Two Discs', 'car', 3],
            ['usb/STICK/PS1/Folder Game/', 'Folder Game', 'usb', 1], ['usb/STICK/PS1/Loose_Game.chd', 'Loose Game', 'usb', 1], ['usb/STICK/PS1/Sheet Game.cue', 'Sheet Game', 'usb', 1],
            ['own/Pad_Test.exe', 'Pad Test', 'own', 1]]);
        const by = (id) => list.filter((g) => g.id === id)[0];
        assert.strictEqual(by('car/Alpha Quest').size, CUE('Alpha Quest.bin').length + RAW.length);
        assert.strictEqual(by('usb/STICK/PS1/Sheet Game.cue').size, RAW.length, 'a sheet\'s size is its disc\'s');
        assert.deepStrictEqual([by('usb/STICK/PS1/Folder Game/').stick, by('usb/STICK/PS1/Folder Game/').size], ['STICK', CUE('fg (Track 1).bin').length + RAW.length + 3000]);
        assert.deepStrictEqual(G.list({ library: lib, media: path.join(tmp, 'no-media'), builtIn: null }).map((g) => g.where), ['car', 'car', 'car'], 'no stick, and nothing that came with the loader');
    });
    await check('games: a game is started from its sheet, its one file or a list of its discs in order, written when it brought none; its card and state are kept by its name', () => {
        let r = G.resolve(where, 'car/Alpha Quest');
        assert.deepStrictEqual([r.start, r.card, r.state, r.system], [path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.cue'), path.join(lib, 'saves', 'Alpha Quest.mcd'), path.join(lib, 'saves', 'Alpha Quest.state'), path.join(lib, 'bios')]);
        r = G.resolve(where, 'car/Two Discs');
        assert.strictEqual(r.start, path.join(lib, 'lists', 'Two Discs.m3u'));
        assert.deepStrictEqual(lines(r.start), [1, 2, 10].map((n) => path.join(lib, 'games', 'Two Discs', 'Two Discs (Disc ' + n + ').chd')), 'disc 2 before disc 10');
        assert.strictEqual(G.resolve(where, 'car/Listed').start, path.join(lib, 'games', 'Listed', 'Listed.m3u'), 'the game\'s own list');
        r = G.resolve(where, 'usb/STICK/PS1/Loose_Game.chd');
        assert.deepStrictEqual([r.start, r.card], [path.join(media, 'STICK', 'PS1', 'Loose_Game.chd'), path.join(lib, 'saves', 'Loose Game.mcd')], 'a stick is only read: its game\'s card is in the car');
        assert.strictEqual(G.resolve(where, 'own/Pad_Test.exe').start, path.join(BUILT_IN, 'Pad_Test.exe'));
        ['car/No Such Game', '../../etc/passwd', 'car/../Alpha Quest', ''].forEach((id) => assert.throws(() => G.resolve(where, id), (e) => e.refused === true, 'the id ' + id));
        const game = G.list(where)[0];
        assert.deepStrictEqual(G.saves(lib, game), { card: 0, state: 0 });
        put(path.join(lib, 'saves', 'Alpha Quest.mcd'), Buffer.alloc(G.CARD_SIZE));
        put(path.join(lib, 'saves', 'Alpha Quest.state'), 'here');
        assert.deepStrictEqual(G.saves(lib, game), { card: G.CARD_SIZE, state: 4 });
        assert.deepStrictEqual([G.forget(where, 'car/Alpha Quest'), G.forget(where, 'car/Alpha Quest'), G.saves(lib, game)], [true, false, { card: G.CARD_SIZE, state: 0 }], 'forgetting where a game was left keeps its memory card');
    });
    await check('games: a game taken out goes with its state and its list, not with its memory card; a BIOS is a file of 512 KB; half files are swept away', () => {
        put(path.join(lib, 'saves', 'Two Discs.state'), 'here');
        put(path.join(lib, 'saves', 'Two Discs.mcd'), Buffer.alloc(G.CARD_SIZE));
        assert.deepStrictEqual(G.carGames(lib).map((g) => g.name + ' ' + g.files), ['Alpha Quest 2', 'Empty 0', 'Listed 3', 'Only notes 1', 'Two Discs 3']);
        assert.deepStrictEqual([G.removeGame(lib, 'two discs'), G.removeGame(lib, 'Two Discs'), G.removeGame(lib, '../saves')], [true, false, false]);
        assert.deepStrictEqual([fs.existsSync(path.join(lib, 'games', 'Two Discs')), fs.existsSync(path.join(lib, 'saves', 'Two Discs.state')), fs.existsSync(path.join(lib, 'lists', 'Two Discs.m3u')), fs.existsSync(path.join(lib, 'saves', 'Two Discs.mcd'))], [false, false, false, true]);
        put(path.join(lib, 'bios', 'scph1001.bin'), Buffer.alloc(G.BIOS_SIZE));
        put(path.join(lib, 'bios', 'notes.bin'), Buffer.alloc(100));
        assert.deepStrictEqual(G.biosList(lib).map((f) => f.name), ['scph1001.bin']);
        fs.unlinkSync(path.join(lib, 'bios', 'scph1001.bin')); fs.unlinkSync(path.join(lib, 'bios', 'notes.bin'));
        put(path.join(lib, 'games', 'Half', '.7.123.part'), 'half a game');
        put(path.join(lib, 'games', 'Alpha Quest', '.8.123.part'), 'half a file');
        G.sweep(lib);
        assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games')).sort(), ['Alpha Quest', 'Listed', 'Only notes']);
        assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games', 'Alpha Quest')).sort(), ['Alpha Quest.bin', 'Alpha Quest.cue']);
        fs.unlinkSync(path.join(lib, 'games', 'Only notes', 'readme.txt')); fs.rmdirSync(path.join(lib, 'games', 'Only notes'));
        fs.unlinkSync(path.join(lib, 'saves', 'Two Discs.mcd')); fs.unlinkSync(path.join(lib, 'saves', 'Alpha Quest.mcd'));
    });
    await check('games: the app\'s user is the number in its folder\'s name; the user the emulator runs as is the head unit\'s "nobody"', () => {
        const oap = path.join(tmp, 'oap');
        put(path.join(oap, 'oap_12201', 'source', 'package.json'), JSON.stringify({ name: 'mainapp' }));
        put(path.join(oap, 'oap_12345', 'source', 'package.json'), JSON.stringify({ name: 'clucraft_ps1', version: '0.1.0' }));
        put(path.join(oap, 'oap_x', 'source', 'package.json'), JSON.stringify({ name: 'clucraft_ps1' }));
        const app = G.findApp(oap);
        assert(app && app.uid === 12345 && app.root === path.join(oap, 'oap_12345') && app.data === path.join(oap, 'oap_12345', 'data'));
        assert.strictEqual(G.findApp(path.join(tmp, 'no-oap')), null);
        assert.strictEqual(G.APP, 'clucraft_ps1');
        put(path.join(tmp, 'etc', 'passwd'), 'root:x:0:0:root:/root:/bin/sh\nnobody:x:65534:65534:nobody:/nonexistent:/bin/false\n');
        assert.deepStrictEqual(G.runAs(path.join(tmp, 'etc')), { uid: 65534, gid: 65534 });
        put(path.join(tmp, 'etc2', 'passwd'), 'root:x:0:0:root:/root:/bin/sh\n');
        assert.throws(() => G.runAs(path.join(tmp, 'etc2')), /no user "nobody"/);
    });

    /* ---------- games that come zipped ---------- */
    await check('zip: what is in one is listed, and comes out as it went in, stored or deflated; one that lies about a size, is locked or damaged is refused', async () => {
        const big = Buffer.alloc(300000); for (let i = 0; i < big.length; i++) big[i] = (i * 7) & 255;
        const z = put(path.join(tmp, 'a.zip'), zipOf([{ name: 'Game/Game.cue', data: Buffer.from(CUE('Game.bin')) }, { name: 'Game/', data: Buffer.alloc(0), store: true }, { name: 'Game/Game.bin', data: big }, { name: 'stored.bin', data: RAW, store: true }, { name: 'empty.txt', data: Buffer.alloc(0), store: true }]));
        const list = loader.unzip.entries(z);
        assert.deepStrictEqual(list.map((e) => [e.name, e.size, e.dir]), [['Game/Game.cue', CUE('Game.bin').length, false], ['Game/', 0, true], ['Game/Game.bin', 300000, false], ['stored.bin', RAW.length, false], ['empty.txt', 0, false]]);
        const seen = [];
        assert.strictEqual(await loader.unzip.extract(z, list[2], path.join(tmp, 'out.bin'), (n) => seen.push(n)), 300000);
        assert(fs.readFileSync(path.join(tmp, 'out.bin')).equals(big) && seen[seen.length - 1] === 300000, 'a deflated file');
        await loader.unzip.extract(z, list[3], path.join(tmp, 'out2.bin'));
        assert(fs.readFileSync(path.join(tmp, 'out2.bin')).equals(RAW), 'a stored file');
        assert.strictEqual(await loader.unzip.extract(z, list[4], path.join(tmp, 'out3.bin')), 0);
        const fails = async (file, i, re, what) => { let e = null; try { await loader.unzip.extract(file, loader.unzip.entries(file)[i], path.join(tmp, 'bad.bin')); } catch (x) { e = x; } assert(e && e.zip === true && re.test(e.message), what + ': ' + (e && e.message)); assert(!fs.existsSync(path.join(tmp, 'bad.bin')), what + ': a half file was left'); };
        await fails(put(path.join(tmp, 'b.zip'), zipOf([{ name: 'liar.bin', data: big, says: 1000 }])), 0, /damaged/, 'more in it than it says');
        await fails(put(path.join(tmp, 'c.zip'), zipOf([{ name: 'short.bin', data: big, says: big.length + 1 }])), 0, /damaged/, 'less in it than it says');
        await fails(put(path.join(tmp, 'd.zip'), zipOf([{ name: 'locked.bin', data: big, flags: 1 }])), 0, /password/, 'a locked one');
        await fails(put(path.join(tmp, 'e.zip'), zipOf([{ name: 'odd.bin', data: big, method: 12 }])), 0, /not read here/, 'another way of packing');
        assert.throws(() => loader.unzip.entries(put(path.join(tmp, 'f.zip'), 'no zip at all, only some text that is long enough')), (e) => e.zip === true && /not a zip/.test(e.message));
        assert.throws(() => loader.unzip.entries(z + '.missing'), /ENOENT/);
    });

    /* ---------- where the page is, and the firewall ---------- */
    await check('loader: the page is on the car\'s own Wi-Fi; on a Wi-Fi the car has joined only when the app asks, and that one is first then; never on the car\'s other networks', () => {
        const v4 = (address, internal) => [{ family: 'IPv4', address, internal: !!internal }, { family: 'IPv6', address: 'fe80::1', internal: !!internal }];
        const all = { lo: v4('127.0.0.1', true), wlan_bridge: v4('172.16.222.97'), wlan0: v4('192.168.1.50'), vlan3: v4('160.48.199.99'), socnet0: v4('169.254.1.1'), uap0: v4('172.16.250.1') };
        const names = (list) => list.map((i) => i.name + ' ' + i.kind);
        assert.deepStrictEqual(names(loader.service.carWifi(null, false, all)), ['wlan_bridge car', 'uap0 car']);
        assert.deepStrictEqual(names(loader.service.carWifi(null, true, all)), ['wlan0 joined', 'wlan_bridge car', 'uap0 car']);
        assert.deepStrictEqual(names(loader.service.carWifi(['lo'], false, all)), ['lo car']);
        assert.strictEqual(loader.service.PORT, 8495, 'the loader\'s port is its own (8493 is the NES game loader\'s, 8494 the SNES one\'s)');
        assert.deepStrictEqual(loader.nft.rulesFor('input', ['wlan_bridge', 'x"; drop'], 8495).map((r) => r.join(' ')), ['iifname "wlan_bridge" tcp dport 8495 accept comment "clucraft-ps1-loader"']);
        assert.deepStrictEqual(loader.nft.rulesFor('output', ['uap0'], 8495).map((r) => r.join(' ')), ['oifname "uap0" tcp sport 8495 accept comment "clucraft-ps1-loader"']);
        assert.deepStrictEqual(loader.nft.rulesFor('forward', ['uap0'], 8495), []);
    });

    /* ---------- the service: the page a phone sends games through ---------- */
    const request = (method, address, body) => new Promise((resolve, reject) => {
        const u = require('url').parse(address);
        const r = http.request({ method, hostname: u.hostname, port: u.port, path: u.path, headers: body ? { 'Content-Length': body.length } : {} }, (m) => { const parts = []; m.on('data', (d) => parts.push(d)); m.on('end', () => resolve({ status: m.statusCode, type: m.headers['content-type'], body: Buffer.concat(parts).toString() })); });
        r.on('error', reject);
        r.end(body);
    });
    const answer = (r) => { try { return JSON.parse(r.body); } catch (e) { return {}; } };
    {
        // the head unit's firewall in small: it drops what no rule accepts (not on Windows: the stand-in is a shell script)
        const state = path.join(tmp, 'nft.json'), nftProgram = process.platform === 'win32' ? null : path.join(tmp, 'nft');
        const rules = (family, table, chain) => JSON.parse(fs.readFileSync(state, 'utf8')).tables.find((t) => t.family === family && t.name === table).chains.find((c) => c.name === chain).rules.map((r) => r.text);
        fs.writeFileSync(state, JSON.stringify({ next: 100, tables: [
            { family: 'ip', name: 'filter', chains: [{ name: 'INPUT', hook: 'input', policy: 'drop', rules: [{ text: 'ct state established,related accept', handle: 5 }] }, { name: 'OUTPUT', hook: 'output', policy: 'drop', rules: [] }] }] }));
        if (nftProgram) { fs.writeFileSync(nftProgram, '#!/bin/sh\nFAKE_NFT_STATE="' + state + '" exec "' + process.execPath + '" "' + path.join(ROOT, 'test', 'fake-nft.js') + '" "$@"\n'); fs.chmodSync(nftProgram, 0o755); }
        const said = [], PORT = 18495;
        const service = loader.service.createService({ listen: sock('page'), library: lib, media, builtIn: BUILT_IN, port: PORT, interfaces: ['lo', 'Loopback Pseudo-Interface 1'], nft: nftProgram, asSelf: true, exit: false, refreshMs: 100, idleMs: 1e9, soundPipe: null, log: (s) => said.push(s) });
        const phone = new Phone({ socket: sock('page'), log });
        let base = null;
        try {
            await check('page: the app asks, and gets a page behind an address nobody can guess' + (nftProgram ? ', its port open in the firewall' : ''), async () => {
                const lost = new Phone({ socket: sock('no-loader'), log });
                lost.open();
                await until('no loader', () => lost.state.step === 'missing');
                lost.close();
                phone.open();
                await until('the page', () => phone.state.step === 'open' && phone.state.page.url);
                base = phone.state.page.url;
                assert(new RegExp('^http://127\\.0\\.0\\.1:' + PORT + '/[0-9a-f]{20}/$').test(base), base);
                if (nftProgram) {
                    await until('the rules', () => rules('ip', 'filter', 'INPUT').length === 2);
                    assert.strictEqual(rules('ip', 'filter', 'INPUT')[0], 'iifname "lo" tcp dport ' + PORT + ' accept comment "clucraft-ps1-loader"');
                }
                let r = null;
                for (let i = 0; i < 60 && !r; i++) { r = await request('GET', base).catch(() => null); if (!r) await sleep(50); }
                assert(r && r.status === 200 && /^text\/html/.test(r.type) && /Choose a game's files/.test(r.body) && r.body === loader.page.HTML, 'the page: ' + (r && r.status));
                assert.strictEqual((await request('GET', base.slice(0, -1))).status, 302);
                for (const wrong of ['http://127.0.0.1:' + PORT + '/', base.replace(/[0-9a-f]\/$/, 'x/'), base.replace(/\/$/, 'ff/'), 'http://127.0.0.1:' + PORT + '/' + '0'.repeat(20) + '/games', base + 'other']) {
                    assert.strictEqual((await request('GET', wrong)).status, 404, wrong);
                }
                assert.deepStrictEqual(answer(await request('GET', base + 'games')).games.map((g) => g.name), ['Alpha Quest', 'Listed']);
            });
            await check('page: a sheet and its tracks sent one after the other are one game in the loader\'s folder; what is no game is refused and leaves nothing', async () => {
                const q = (name, game) => base + 'games?name=' + encodeURIComponent(name) + '&game=' + encodeURIComponent(game);
                let r = await request('POST', q('../../Sent Game (USA).cue', 'Sent Game (USA)'), Buffer.from(CUE('Sent Game (USA) (Track 1).bin')));
                assert.deepStrictEqual([r.status, answer(r)], [200, { ok: true, name: 'Sent Game (USA)', size: CUE('Sent Game (USA) (Track 1).bin').length, files: 1, replaced: false, bios: false }]);
                r = await request('POST', q('Sent Game (USA) (Track 1).bin', 'Sent Game (USA)'), Buffer.alloc(100000, 0x55));
                assert.deepStrictEqual([r.status, answer(r).files, answer(r).replaced], [200, 2, false], 'a track of a game with a sheet needs no mark');
                r = await request('POST', q('sent game (usa) (track 1).BIN', 'Sent Game (USA)'), Buffer.alloc(100001, 0x56));
                assert.deepStrictEqual([r.status, answer(r).files, answer(r).replaced], [200, 2, true], 'sent again, whatever its letters\' case: the file is replaced');
                assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games', 'Sent Game (USA)')).sort(), ['Sent Game (USA).cue', 'sent game (usa) (track 1).bin']);
                r = await request('POST', q('notes.txt', 'Notes'), Buffer.from('hello'));
                assert(r.status === 400 && /not a file of a PlayStation game/.test(answer(r).error), r.body);
                r = await request('POST', q('Mystery.bin', 'Mystery'), Buffer.alloc(50000, 3));
                assert(r.status === 400 && /send a \.cue with it/.test(answer(r).error), r.body);
                r = await request('POST', q('setup.exe', 'Setup'), Buffer.concat([Buffer.from('MZ'), Buffer.alloc(50000)]));
                assert(r.status === 400 && /Windows/.test(answer(r).error), r.body);
                assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games')).sort(), ['Alpha Quest', 'Listed', 'Sent Game (USA)'], 'a refused file left a folder');
                assert(!fs.readdirSync(lib).some((f) => /\.part$/.test(f)));
                r = await request('POST', q('scph5501.bin', 'scph5501'), Buffer.alloc(G.BIOS_SIZE, 1));
                assert.deepStrictEqual([r.status, answer(r).bios, answer(r).name], [200, true, 'scph5501.bin'], 'a .bin of 512 KB is a PlayStation BIOS');
                assert.deepStrictEqual([fs.readdirSync(path.join(lib, 'bios')), fs.existsSync(path.join(lib, 'games', 'scph5501'))], [['scph5501.bin'], false]);
                await until('the app hearing of it', () => (phone.state.page.saved || []).length >= 7);
                const heard = phone.state.page.saved;
                assert.deepStrictEqual(heard.map((s) => (s.refused ? 'refused' : s.bios ? 'bios' : 'saved')), ['saved', 'saved', 'saved', 'refused', 'refused', 'refused', 'bios'], JSON.stringify(heard));
                const state = answer(await request('GET', base + 'games'));
                assert.deepStrictEqual([state.games.map((g) => g.name + ' ' + g.files), state.bios.map((b) => b.name)], [['Alpha Quest 2', 'Listed 3', 'Sent Game (USA) 2'], ['scph5501.bin']]);
                assert(state.free > 1e9, 'the room left: ' + state.free);
            });
            await check('page: a .zip is kept until it is whole, unpacked into the game, and gone; a zip without a game, or one that lies, leaves nothing', async () => {
                const track = Buffer.alloc(200000); for (let i = 0; i < track.length; i++) track[i] = (i * 13) & 255;
                const zip = zipOf([{ name: 'Zipped Game (Europe)/Zipped Game (Europe).cue', data: Buffer.from(CUE('Zipped Game (Europe).bin')) }, { name: 'Zipped Game (Europe)/Zipped Game (Europe).bin', data: track }, { name: 'Zipped Game (Europe)/readme.txt', data: Buffer.from('hello') }, { name: '__MACOSX/', data: Buffer.alloc(0), store: true }]);
                let r = await request('POST', base + 'games?name=' + encodeURIComponent('Zipped Game (Europe).zip') + '&game=' + encodeURIComponent('Zipped Game (Europe)'), zip);
                assert.deepStrictEqual([r.status, answer(r).name, answer(r).files, answer(r).bios], [200, 'Zipped Game (Europe)', 2, false], r.body);
                const dir = path.join(lib, 'games', 'Zipped Game (Europe)');
                assert.deepStrictEqual(fs.readdirSync(dir).sort(), ['Zipped Game (Europe).bin', 'Zipped Game (Europe).cue']);
                assert(fs.readFileSync(path.join(dir, 'Zipped Game (Europe).bin')).equals(track), 'the track is not what was zipped');
                r = await request('POST', base + 'games?name=Nothing.zip&game=Nothing', zipOf([{ name: 'readme.txt', data: Buffer.from('hello') }]));
                assert(r.status === 400 && /no PlayStation game in the zip/.test(answer(r).error), r.body);
                r = await request('POST', base + 'games?name=Liar.zip&game=Liar', zipOf([{ name: 'Liar.cue', data: Buffer.from(CUE('Liar.bin')) }, { name: 'Liar.bin', data: track, says: 5000 }]));
                assert(r.status === 400 && /damaged/.test(answer(r).error), r.body);
                r = await request('POST', base + 'games?name=NoZip.zip&game=NoZip', Buffer.alloc(3000, 0x41));
                assert(r.status === 400 && /not a zip/.test(answer(r).error), r.body);
                // a zip of only a BIOS is a BIOS
                r = await request('POST', base + 'games?name=bios.zip&game=bios', zipOf([{ name: 'SCPH1001.BIN', data: Buffer.alloc(G.BIOS_SIZE, 2) }]));
                assert.deepStrictEqual([r.status, answer(r).bios], [200, true], r.body);
                assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'bios')).sort(), ['scph1001.bin', 'scph5501.bin'], 'a BIOS is kept under a name in small letters, however it came');
                assert.deepStrictEqual(fs.readdirSync(path.join(lib, 'games')).sort(), ['Alpha Quest', 'Listed', 'Sent Game (USA)', 'Zipped Game (Europe)']);
                assert.deepStrictEqual(fs.readdirSync(lib).sort(), ['bios', 'games', 'lists', 'saves'], 'a zip, or a half of one, was left in the library');
                // and out again: its memory card stays
                put(path.join(lib, 'saves', 'Zipped Game (Europe).mcd'), Buffer.alloc(G.CARD_SIZE));
                assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent('zipped game (europe)'))).status, 200);
                assert.strictEqual((await request('DELETE', base + 'games?name=' + encodeURIComponent('zipped game (europe)'))).status, 404);
                assert.strictEqual((await request('PUT', base + 'games', Buffer.from('x'))).status, 405);
                assert(!fs.existsSync(dir) && fs.existsSync(path.join(lib, 'saves', 'Zipped Game (Europe).mcd')));
                fs.unlinkSync(path.join(lib, 'saves', 'Zipped Game (Europe).mcd'));
            });
            await check('page: when the app leaves the screen the page is gone' + (nftProgram ? ', and the firewall is as it was' : ''), async () => {
                phone.close();
                await until('the page gone', () => service.status().page.open === false);
                if (nftProgram) await until('the rules gone', () => rules('ip', 'filter', 'INPUT').length === 1 && !rules('ip', 'filter', 'OUTPUT').length);
                let r = 'answered';
                for (let i = 0; i < 60 && r === 'answered'; i++) { r = await request('GET', base).then(() => 'answered', (e) => e.code); if (r === 'answered') await sleep(50); }
                assert.strictEqual(r, 'ECONNREFUSED', 'the page still answers');
                assert(said.some((l) => /^page open for /.test(l)) && said.some((l) => /^page closed/.test(l)) && said.some((l) => /^saved Sent Game \(USA\)/.test(l)), said.join(' | '));
            });
        } finally {
            phone.close();
            service.stop(0);
        }
        await check('page: nothing is begun that would leave the disk with less than half a gigabyte free; a file bigger than three gigabytes is not taken', async () => {
            const told = [];
            let free = G.RESERVE + 1000000;
            const page = loader.page.createPage({ token: 'ab'.repeat(10), port: PORT + 1, dir: lib, tell: (m) => told.push(m), free: () => free });
            page.listen(['127.0.0.1']);
            try {
                await until('the page listening', () => told.some((m) => m.event === 'listening' && m.addresses.length === 1));
                const at = 'http://127.0.0.1:' + (PORT + 1) + '/' + 'ab'.repeat(10) + '/games';
                let r = await request('POST', at + '?name=Big.chd&game=Big', Buffer.concat([CHD, Buffer.alloc(1200000)]));
                assert(r.status === 507 && /no room in the car: 0 MB left/.test(answer(r).error), r.body);
                r = await request('POST', at + '?name=Small.chd&game=Small', CHD);
                assert.strictEqual(r.status, 200, r.body);
                // (a zip lies beside what comes out of it for a while: it needs its size twice)
                r = await request('POST', at + '?name=Z.zip&game=Z', Buffer.alloc(600000, 1));
                assert.strictEqual(r.status, 507, r.body);
                free = -1;                              // (it cannot be told: the disk says so itself when it is full)
                assert.strictEqual(answer(await request('GET', at)).free, -1);
                assert.strictEqual(G.removeGame(lib, 'Small'), true);
                assert(told.some((m) => m.event === 'refused' && /no room/.test(m.why)) && told.some((m) => m.event === 'saved' && m.name === 'Small'));
            } finally { page.close(); }
            assert(G.MAX_FILE === 3 * 1024 * 1024 * 1024 && G.RESERVE === 512 * 1024 * 1024);
        });
    }

    /* ---------- the service: the games, and the emulator that runs one (a stand-in for it: test/fake-core.js) ---------- */
    {
        const coreLog = path.join(tmp, 'core.log'), said = [];
        const service = loader.service.createService({ listen: sock('games'), library: lib, media, builtIn: BUILT_IN, nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null,
            coreEnv: { FAKE_CORE_LOG: coreLog }, log: (s) => said.push(s) });
        const view = { pics: 0, snd: 0, last: null, info: null, figures: [], discs: [], ends: [] };
        const game = () => new Game({ socket: sock('games'), log,
            onGame: (g) => { view.info = g; },
            onPicture: (w, h, px) => { view.pics++; view.last = { w, h, bytes: px.length, buttons: px[0] | (px[1] << 8), kind: px[2], lx: px[4], ly: px[5], rx: px[6], ry: px[8], disc: px[9] }; },
            onSound: (b) => { view.snd += b.length; },
            onFigures: (t) => view.figures.push(t), onDisc: (d) => view.discs.push(d), onEnd: (why) => view.ends.push(why) });
        const args = () => lines(coreLog).filter((l) => /^args /.test(l)).pop();
        let changes = 0;
        const library = new Library({ socket: sock('games'), dataDir: path.join(tmp, 'appdata'), log, onChange: () => changes++ });
        mkdirs(path.join(tmp, 'appdata'));
        try {
            await check('library: the app asks the loader for the games: where each is, its discs and size, what is kept of it, the BIOS files, the room left and what the emulator says of itself', async () => {
                assert.strictEqual(library.loader, 'asking');
                library.refresh();
                await until('the list', () => library.loader === 'ok');
                assert.deepStrictEqual(library.games.map((g) => g.id), ['car/Alpha Quest', 'car/Listed', 'car/Sent Game (USA)', 'usb/STICK/PS1/Folder Game/', 'usb/STICK/PS1/Loose_Game.chd', 'usb/STICK/PS1/Sheet Game.cue', 'own/Pad_Test.exe']);
                const by = (id) => library.games.filter((g) => g.id === id)[0];
                assert.deepStrictEqual([by('car/Listed').title, by('car/Listed').discs, by('car/Listed').state, by('car/Listed').card], ['Listed', 2, false, false]);
                assert(/in the car/.test(by('car/Listed').note) && /2 discs/.test(by('car/Listed').note) && /USB stick/.test(by('usb/STICK/PS1/Loose_Game.chd').note) && /comes with the app/.test(by('own/Pad_Test.exe').note), library.games.map((g) => g.note).join(' | '));
                assert.deepStrictEqual([library.bios.slice().sort(), library.core, library.free], [['scph1001.bin', 'scph5501.bin'], true, 8 * 1024 * 1024 * 1024 - G.RESERVE]);
                await until('the emulator\'s word of itself', () => { library.refresh(); return /^ok ps1-core 1 /.test(library.check || ''); });
                assert(/120 frames in \d+ ms, 120 pictures of 320x240/.test(library.check) && said.some((l) => /^core: self-check ok /.test(l)), library.check);
                assert(changes >= 1, 'the app was not told of the list');
                // the game played last is remembered in the app's own folder, and only while the game is there
                assert.strictEqual(library.last(), null);
                library.setLast(by('car/Listed'));
                assert.strictEqual(new Library({ socket: sock('games'), dataDir: path.join(tmp, 'appdata'), log }).last(), null, 'before the list is known there is no game to go on with');
                assert.strictEqual(library.last().id, 'car/Listed');
                const lost = new Library({ socket: sock('no-loader'), dataDir: path.join(tmp, 'appdata'), log });
                lost.refresh();
                await until('no loader', () => lost.loader === 'missing');
                assert.deepStrictEqual(lost.games, []);
            });
            let g = game();
            const card = path.join(lib, 'saves', 'Alpha Quest.mcd'), state = path.join(lib, 'saves', 'Alpha Quest.state');
            await check('play: a game is started by its id out of the list, held until the app lets it run; then its pictures and its sound come, and the pad reaches it', async () => {
                g.start('car/Alpha Quest', { resume: true, vars: { pcsx_rearmed_frameskip_type: 'auto', 'evil; rm -rf': 'x', pcsx_rearmed_drc: 'a`b', other_core_option: 'enabled' } });
                assert.strictEqual(g.step, 'asking');
                await until('the game', () => g.step === 'ready', 400);
                assert.deepStrictEqual([view.info.ok, view.info.rate, view.info.resumed, view.info.discs, view.info.w, view.info.h], [true, 44100, false, 1, 320, 240]);
                assert.strictEqual(args(), ['args --system', path.join(lib, 'bios'), '--game', path.join(lib, 'games', 'Alpha Quest', 'Alpha Quest.cue'), '--card', card, '--state', state, '--var pcsx_rearmed_frameskip_type=auto'].join(' '),
                    'what the emulator is started with: no --resume without a state, and only options that are the emulator\'s, with values that are plain');
                await sleep(200);
                assert.strictEqual(view.pics, 0, 'pictures before the app let the game run');
                g.pad(2, PAD.CROSS | PAD.UP, 12000, -8000, 300, -32768);
                g.sound(true);
                g.run(true);
                await until('pictures with the pad in them', () => view.last && view.last.buttons === (PAD.CROSS | PAD.UP));
                assert.deepStrictEqual(view.last, { w: 320, h: 240, bytes: 320 * 240 * 4, buttons: PAD.CROSS | PAD.UP, kind: 2, lx: 46, ly: 224, rx: 1, ry: 128, disc: 0 });
                await until('sound', () => view.snd >= 2940);
                await until('the figures of a second', () => view.figures.length >= 1);
                assert(view.figures[0].run === 1 && view.figures[0].want === 60, JSON.stringify(view.figures[0]));
                assert.deepStrictEqual(service.status().game, { on: true, id: 'car/Alpha Quest', name: 'Alpha Quest' });
                g.pad(1, PAD.LEFT, 0, 0, 0, 0);
                g.pad(1, PAD.LEFT, 0, 0, 0, 0);
                await until('a pad of the first kind', () => view.last.kind === 1 && view.last.buttons === PAD.LEFT);
                assert.strictEqual(lines(coreLog).filter((l) => /^P /.test(l)).length, 2, 'the pad is sent when it is another than before');
            });
            await check('play: where the game is is saved when the app asks; the game writes its memory card; an option changed is told, once; held, it makes no pictures', async () => {
                g.save();
                await until('the state', () => fs.existsSync(state));
                g.pad(2, PAD.START | PAD.SELECT, 0, 0, 0, 0);
                await until('the memory card', () => fs.existsSync(card) && fs.statSync(card).size === G.CARD_SIZE);
                g.vars({ pcsx_rearmed_frameskip_type: 'auto' });
                g.vars({ pcsx_rearmed_frameskip_type: 'disabled', pcsx_rearmed_dithering: 'enabled' });
                g.vars({ pcsx_rearmed_frameskip_type: 'disabled', pcsx_rearmed_dithering: 'enabled' });
                g.sound(false); g.sound(false);
                g.reset();
                g.run(false);
                await until('the emulator hearing all of it', () => lines(coreLog).indexOf('R 0') >= 0);
                const told = lines(coreLog).filter((l) => /^[VAXS]( |$)/.test(l));
                assert.deepStrictEqual(told, ['A 1', 'S', 'V pcsx_rearmed_frameskip_type=disabled', 'V pcsx_rearmed_dithering=enabled', 'A 0', 'X']);
                await sleep(150);
                const n = view.pics;
                await sleep(250);
                assert.strictEqual(view.pics, n, 'pictures of a held game');
                await g.stop(true);
                assert.deepStrictEqual([g.step, view.ends, lines(coreLog).indexOf('Q 1') >= 0], ['ended', [null], true], 'asked to leave, its end is no error');
                await until('the loader knowing it ended', () => service.status().game.on === false);
                library.refresh();
                await until('the list saying what is kept', () => library.games[0].state && library.games[0].card);
            });
            await check('play: the game goes on where it was left, or from its beginning with "Start over"; a game of several discs is told which one to put in', async () => {
                Object.assign(view, { info: null, ends: [], discs: [] });
                g = game();
                g.start('car/Alpha Quest', { resume: true, vars: {} });
                await until('the game', () => g.step === 'ready', 400);
                assert(view.info.resumed === true && / --resume$/.test(args()), args());
                await g.stop(false);
                assert(lines(coreLog).indexOf('Q 0') >= 0);
                g = game();
                g.start('car/Alpha Quest', { resume: false });
                await until('the game', () => g.step === 'ready', 400);
                assert(view.info.resumed === false && !/--resume/.test(args()), args());
                await g.stop(true);
                g = game();
                g.start('car/Listed', { resume: true });
                await until('the game', () => g.step === 'ready', 400);
                assert.deepStrictEqual([view.info.discs, view.info.disc], [2, 0]);
                g.disc(1);
                await until('the disc', () => view.discs.length === 1);
                assert.deepStrictEqual([view.discs[0], g.info.disc, lines(coreLog).indexOf('C 1') >= 0], [{ disc: 1, discs: 2 }, 1, true]);
                await g.stop(true);
                assert.deepStrictEqual(view.ends, [null, null, null]);
            });
            await check('play: a game that is not in the list is not started, and the app says why; a second game ends the first; forgetting a game\'s place keeps its card', async () => {
                Object.assign(view, { info: null, ends: [] });
                const none = game();
                none.start('car/../../etc/passwd', { resume: true });
                await until('the refusal', () => none.step === 'ended');
                assert.deepStrictEqual(view.ends, ['That game is no longer there']);
                const lost = new Game({ socket: sock('no-loader'), log, onEnd: (why) => view.ends.push(why) });
                lost.start('car/Listed', {});
                await until('no loader', () => lost.step === 'ended');
                assert(/needs the PS1 game loader/.test(view.ends[1]), view.ends[1]);
                view.ends = [];
                const first = game(), second = new Game({ socket: sock('games'), log });
                first.start('car/Listed', { resume: false });
                await until('the first game', () => first.step === 'ready', 400);
                second.start('car/Alpha Quest', { resume: false });
                await until('the second game, and the first one\'s end', () => second.step === 'ready' && first.step === 'ended', 400);
                assert(view.ends.length === 1 && said.some((l) => /is ended: another game is started/.test(l)), JSON.stringify(view.ends));
                // On a head unit (and any Linux) the emulator is asked to go: it writes where the game is and says
                // goodbye, which is no error to show. On Windows it can only be cut off.
                if (process.platform === 'win32') assert(view.ends[0] !== null, 'cut off without a word');
                else { assert.strictEqual(view.ends[0], null); await until('where the first game was left', () => fs.existsSync(path.join(lib, 'saves', 'Listed.state'))); }
                await second.stop(true);
                await until('the loader knowing it ended', () => service.status().game.on === false);
                const a = await new Promise((resolve) => ask(sock('games'), { cmd: 'forget', id: 'car/Alpha Quest' }, (e, m) => resolve(m || { error: e })));
                assert.deepStrictEqual([a.ok, a.forgotten, fs.existsSync(state), fs.existsSync(card)], [true, true, false, true], JSON.stringify(a));
            });
        } finally { service.stop(0); }
        await check('play: an emulator that does not run on this machine is found out before a game is tried, and the app is told why', async () => {
            const said2 = [];
            const broken = loader.service.createService({ listen: sock('broken'), library: lib, media, builtIn: BUILT_IN, nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null,
                coreEnv: { FAKE_CORE_CHECK_FAILS: 'this processor has no SSE4.2' }, log: (s) => said2.push(s) });
            const l2 = new Library({ socket: sock('broken'), dataDir: path.join(tmp, 'appdata'), log });
            try {
                await until('the emulator\'s word of itself', () => { l2.refresh(); return l2.check !== null; });
                assert.strictEqual(l2.check, 'failed: ps1-core: this processor has no SSE4.2');
                assert(said2.some((l) => /^core: self-check FAILED: /.test(l)), said2.join(' | '));
            } finally { broken.stop(0); }
        });
    }

    /* ---------- a USB gamepad, from the program that reads it to the app (a stand-in for that program: test/fake-usbpipe.js) ---------- */
    {
        /** an Xbox pad's report: its buttons (two bytes), triggers (0 to 1023) and both sticks */
        const report = (b4, b5, lt, rt, x, y, rx, ry) => { const d = Buffer.alloc(18); d[0] = 0x20; d[3] = 0x0e; d[4] = b4; d[5] = b5; d.writeUInt16LE(lt || 0, 6); d.writeUInt16LE(rt || 0, 8);
            d.writeInt16LE(x || 0, 10); d.writeInt16LE(y || 0, 12); d.writeInt16LE(rx || 0, 14); d.writeInt16LE(ry || 0, 16); return d; };
        const padLog = path.join(tmp, 'pad.log');
        // the pad, once switched on: A; left on the D-pad; the left stick right with X; both triggers and the right
        // stick up and left; Menu; nothing; the Xbox button, which wants an answer; then it waits to be pulled out
        const does = [report(0x10, 0), report(0, 0x04), report(0x40, 0, 0, 0, 30000, 0), report(0, 0, 1023, 400, 0, 0, -32768, 32767), report(0x04, 0), report(0, 0)].map((b) => b.toString('hex')).concat(['07302a02015b', 'pulled']).join(',');
        const dev = { kind: 'gip', node: '/dev/bus/usb/001/004', iface: 0, epIn: 0x82, epOut: 0x02, packet: 64, vid: 0x045e, pid: 0x02ea, name: 'Controller' };
        const padSaid = [], seen = [], own = [];
        let plugged = false;
        const padService = loader.service.createService({ listen: sock('pad'), nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null, padScanMs: 40, padFind: () => (plugged ? [dev] : []),
            padPipe: [process.execPath, path.join(ROOT, 'test', 'fake-usbpipe.js'), padLog, does], padEnv: process.env, log: (s) => padSaid.push(s) });
        const pad = new Pad({ socket: sock('pad'), log, onChange: () => seen.push([pad.mask, pad.lx, pad.ly, pad.rx, pad.ry].join(' ')), onButtons: (b) => own.push(b) });
        try {
            await check('gamepad: the app asks while its screen shows; an Xbox pad plugged in then is switched on, and its buttons, triggers and sticks are the PlayStation pad\'s in the app', async () => {
                pad.start();
                await until('the loader\'s answer', () => padService.status().pad.on === true);
                await sleep(150);
                assert(pad.name === null && !seen.length && !lines(padLog).length, 'no pad is plugged in yet');
                plugged = true;
                await until('its buttons', () => seen.length >= 6);
                assert.deepStrictEqual(seen.slice(0, 6), [PAD.CROSS + ' 0 0 0 0', PAD.LEFT + ' 0 0 0 0', PAD.SQUARE + ' ' + 117 * 258 + ' 0 0 0', (PAD.L2 | PAD.R2) + ' 0 0 -32768 -32766', PAD.START + ' 0 0 0 0', '0 0 0 0 0']);
                assert.deepStrictEqual(own.slice(0, 6), [XPAD.A, XPAD.LEFT, XPAD.RIGHT | XPAD.X, 0, XPAD.START, 0], 'the pad\'s own buttons, for the tabs: the left stick is the D-pad there');
                assert.deepStrictEqual([pad.name, pad.kind, pad.sony], ['Controller', 'gip', false]);
                const log0 = lines(padLog);
                assert.strictEqual(log0[0], 'args /dev/bus/usb/001/004 0 82 2 64', 'what the program is started with');
                assert.deepStrictEqual(log0.slice(1, 5), ['out 0520000100', 'out 0520010f06', 'out 0a200203000114', 'out 062003020100'], 'what switches the pad on');
                await until('the Xbox button in the app', () => own.indexOf(XPAD.GUIDE) >= 0);
                assert(wantsOut(own[own.length - 1]) && seen.length === 6, 'the Xbox button is the way out of a game, and no button of the game\'s');
                assert.strictEqual(padService.status().page.open, false, 'a gamepad opens no page and no port');
            });
            await check('gamepad: pulled out, it is gone for the app and everything it held is let go; the screen going lets go of the pad', async () => {
                plugged = false;
                fs.writeFileSync(padLog + '.pull', '');
                await until('the pad gone', () => lines(padLog).indexOf('gone') >= 0 && pad.name === null && padService.status().pad.name === null);
                assert(padSaid.some((l) => /gamepad: unplugged/.test(l)), padSaid.join(' | '));
                fs.unlinkSync(padLog + '.pull');
                plugged = true;
                await until('the pad again', () => lines(padLog).filter((l) => /^args /.test(l)).length === 2 && seen.length >= 7);
                assert.strictEqual(seen[6], PAD.CROSS + ' 0 0 0 0');
                pad.stop();
                assert.strictEqual(seen[seen.length - 1], '0 0 0 0 0', 'a button held when the screen goes is let go');
                await until('the loader letting go', () => padService.status().pad.on === false && lines(padLog).indexOf('end') >= 0);
            });
        } finally {
            pad.stop();
            padService.stop(0);
        }
    }

    /* ---------- a PlayStation 5 pad (DualSense) on a cable: found on the bus, its report read, and through the loader to the app ---------- */
    {
        const F = loader.pad.PAD_FULL;
        /** a DualSense's report: both sticks and the triggers (0 to 255), then its three bytes of buttons (the first with the D-pad's number, 8 for nothing) */
        const report = (lx, ly, rx, ry, l2, r2, b8, b9, b10) => { const d = Buffer.alloc(64); d[0] = 0x01; d[1] = lx; d[2] = ly; d[3] = rx; d[4] = ry; d[5] = l2 || 0; d[6] = r2 || 0; d[7] = 0x5a; d[8] = b8; d[9] = b9 || 0; d[10] = b10 || 0; return d; };
        const still = (b8, b9, b10) => report(128, 128, 128, 128, 0, 0, b8, b9, b10);
        const dev = { kind: 'dualsense', node: '/dev/bus/usb/001/005', iface: 3, epIn: 0x84, epOut: 0x03, packet: 64, vid: 0x054c, pid: 0x0ce6, name: 'DualSense Wireless Controller' };
        await check('ps5 pad: found on the USB bus by its buttons\' interface, its headset\'s left alone; an Xbox pad is found as before; a pad a driver has, a keyboard and another Sony device are not taken', () => {
            // what sysfs lists: the files' texts, the folders' entries, and which interfaces a kernel driver has
            const files = {}, dirs = {}, driven = {}, SYS = '/sys/bus/usb/devices';
            const usb = (name, bus, num, vid, pid, product) => { const d = SYS + '/' + name; files[d + '/busnum'] = String(bus); files[d + '/devnum'] = String(num); files[d + '/idVendor'] = vid; files[d + '/idProduct'] = pid; files[d + '/product'] = product; };
            const iface = (name, cls, sub, proto, num, eps, driver) => {
                const d = SYS + '/' + name;
                files[d + '/bInterfaceClass'] = cls; files[d + '/bInterfaceSubClass'] = sub; files[d + '/bInterfaceProtocol'] = proto; files[d + '/bInterfaceNumber'] = num;
                dirs[d] = eps.map((e) => 'ep_' + e[0]).concat(['bInterfaceClass', 'uevent']);
                eps.forEach((e) => { files[d + '/ep_' + e[0] + '/bEndpointAddress'] = e[0]; files[d + '/ep_' + e[0] + '/bmAttributes'] = e[1]; files[d + '/ep_' + e[0] + '/wMaxPacketSize'] = '0040'; });
                if (driver) driven[d + '/driver'] = true;
            };
            const INT = '03', ISO = '09';
            // a DualSense: a headset's three interfaces (USB audio), then its buttons with an interrupt endpoint each way
            usb('1-1', 1, 5, '054c', '0ce6', 'DualSense Wireless Controller');
            iface('1-1:1.0', '01', '01', '00', '00', []); iface('1-1:1.1', '01', '02', '00', '01', [['01', ISO]]); iface('1-1:1.2', '01', '02', '00', '02', [['82', '05']]);
            iface('1-1:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]]);
            // an Xbox pad: its buttons, and its headset's interface
            usb('1-2', 1, 6, '045e', '02ea', 'Controller');
            iface('1-2:1.0', 'ff', '47', 'd0', '00', [['02', INT], ['82', INT]]); iface('1-2:1.1', 'ff', '47', 'd0', '01', [['03', ISO], ['83', ISO]]);
            // a keyboard; a Sony pad that is not on the list; a DualSense Edge behind a hub; one a kernel driver has (a PC)
            usb('1-3', 1, 7, '046d', 'c31c', 'USB Keyboard'); iface('1-3:1.0', '03', '01', '01', '00', [['81', INT], ['01', INT]]);
            usb('1-4', 1, 9, '054c', '09cc', 'Wireless Controller'); iface('1-4:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]]);
            usb('2-1.2', 2, 8, '054c', '0df2', 'DualSense Edge Wireless Controller'); iface('2-1.2:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]]);
            usb('2-2', 2, 11, '054c', '0ce6', 'DualSense Wireless Controller'); iface('2-2:1.3', '03', '00', '00', '03', [['84', INT], ['03', INT]], true);
            const names = Object.keys(dirs).map((d) => d.slice(SYS.length + 1)).concat(['usb1', '1-1', '1-0:1.0']);
            const io = { list: (d) => (d === SYS ? names : dirs[d] || []), read: (f) => (f in files ? files[f] : null), has: (f) => !!driven[f] };
            assert.deepStrictEqual(loader.pad.find({ sys: SYS, dev: '/dev/bus/usb', io }), [
                dev,
                { kind: 'gip', node: '/dev/bus/usb/001/006', iface: 0, epIn: 0x82, epOut: 0x02, packet: 64, vid: 0x045e, pid: 0x02ea, name: 'Controller' },
                { kind: 'dualsense', node: '/dev/bus/usb/002/008', iface: 3, epIn: 0x84, epOut: 0x03, packet: 64, vid: 0x054c, pid: 0x0df2, name: 'DualSense Edge Wireless Controller' }]);
        });
        await check('ps5 pad: its report is read as the kernel\'s driver has it: every button in its place, the D-pad\'s eight ways, the sticks from end to end, the triggers; the PS button is the way out; nothing is sent to it', () => {
            const ds = new loader.pad.DualSense(), b = (d) => ds.packet(d);
            assert.deepStrictEqual(ds.start(), [], 'it tells its buttons unasked');
            // byte 8: Square, Cross, Circle, Triangle above the D-pad's number; byte 9: L1, R1, (L2, R2,) Create, Options, L3, R3
            [[0x18, 0, F.X], [0x28, 0, F.A], [0x48, 0, F.B], [0x88, 0, F.Y], [8, 0x01, F.L], [8, 0x02, F.R], [8, 0x10, F.SELECT], [8, 0x20, F.START], [8, 0x40, F.LS], [8, 0x80, F.RS]]
                .forEach((t) => { const r = b(still(t[0], t[1])); assert.deepStrictEqual([r.buttons, r.state.buttons], [t[2], t[2]], 'bytes ' + t[0].toString(16) + ' ' + t[1].toString(16)); });
            assert.deepStrictEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 15].map((h) => b(still(h)).buttons),
                [F.UP, F.UP | F.RIGHT, F.RIGHT, F.DOWN | F.RIGHT, F.DOWN, F.DOWN | F.LEFT, F.LEFT, F.UP | F.LEFT, 0, 0], 'the D-pad: 0 is up, then clockwise; 8 and above nothing');
            // the triggers are numbers (their two bits among the buttons say no more, and are not counted)
            let r = b(report(128, 128, 128, 128, 255, 85, 8, 0x0c));
            assert.deepStrictEqual([r.buttons, r.state.lt, r.state.rt, r.state.rt >> 2], [0, loader.pad.TRIGGER_MAX, 341, TRIGGER], 'a third of the way is where the app has L2 and R2');
            // the sticks: left and up are 0 on the pad; told with right and up the greater numbers, from end to end
            r = b(report(0, 0, 255, 255, 0, 0, 8));
            assert.deepStrictEqual([r.state.lx, r.state.ly, r.state.rx, r.state.ry, r.state.buttons, r.buttons], [-32768, 32767, 32767, -32768, 0, F.LEFT | F.UP], 'the left stick is the D-pad too for the tabs, not for the game');
            r = b(still(8));
            assert([r.state.lx, r.state.ly, r.state.rx, r.state.ry].every((v) => (v >> 8) === 0 || (v >> 8) === -1) && r.buttons === 0, 'at rest: ' + JSON.stringify(r.state));
            // the PS button is told as the Xbox button is: among the pad's own buttons, not the game's
            r = b(still(0x28, 0, 0x01));
            assert.deepStrictEqual([r.buttons, r.state.buttons, wantsOut(r.buttons), toPs1(r.state.buttons, 0, 0)], [F.A | F.GUIDE, F.A, true, PAD.CROSS]);
            assert.strictEqual(b(still(8, 0, 0x06)).buttons, 0, 'the touchpad pressed and the microphone\'s button are nothing');
            // what is not its report of 64 bytes' beginning is left alone
            const other = still(0x28); other[0] = 0x31;
            assert.deepStrictEqual([b(other), b(Buffer.from([0x01, 128, 128, 128, 128])), b(null)], [{}, {}, {}]);
        });
        const padLog = path.join(tmp, 'ps5.log');
        // the pad, unasked: Cross; left on the D-pad; the left stick right with Square; both triggers and the right
        // stick up and left; Options; nothing; the PS button; then it waits to be pulled out
        const does = ['unasked'].concat([still(0x28), still(6), report(248, 128, 128, 128, 0, 0, 0x18), report(128, 128, 0, 0, 255, 100, 8), still(8, 0x20), still(8), still(8, 0, 0x01)].map((d) => d.toString('hex'))).concat(['pulled']).join(',');
        const padSaid = [], seen = [], own = [];
        let plugged = false;
        const padService = loader.service.createService({ listen: sock('ps5'), nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null, padScanMs: 40, padFind: () => (plugged ? [dev] : []),
            padPipe: [process.execPath, path.join(ROOT, 'test', 'fake-usbpipe.js'), padLog, does], padEnv: process.env, log: (s) => padSaid.push(s) });
        const pad = new Pad({ socket: sock('ps5'), log, onChange: () => seen.push([pad.mask, pad.lx, pad.ly, pad.rx, pad.ry].join(' ')), onButtons: (b) => own.push(b) });
        try {
            await check('ps5 pad: plugged in, the loader reads its buttons\' interface and sends it nothing; its buttons, triggers and sticks are the game\'s own in the app, and the app knows it for a PlayStation pad; pulled out, it is gone', async () => {
                pad.start();
                await until('the loader\'s answer', () => padService.status().pad.on === true);
                plugged = true;
                await until('its buttons', () => seen.length >= 6);
                assert.deepStrictEqual(seen.slice(0, 6), [PAD.CROSS + ' 0 0 0 0', PAD.LEFT + ' 0 0 0 0', PAD.SQUARE + ' ' + 120 * 258 + ' 258 0 0', (PAD.L2 | PAD.R2) + ' 0 0 -32768 -32766', PAD.START + ' 0 0 0 0', '0 0 0 0 0']);
                assert.deepStrictEqual(own.slice(0, 6), [XPAD.A, XPAD.LEFT, XPAD.RIGHT | XPAD.X, 0, XPAD.START, 0], 'the pad\'s own buttons, for the tabs');
                assert.deepStrictEqual([pad.name, pad.kind, pad.sony, padService.status().pad.kind], ['DualSense Wireless Controller', 'dualsense', true, 'dualsense']);
                await until('the PS button in the app', () => own.indexOf(XPAD.GUIDE) >= 0);
                assert(wantsOut(own[own.length - 1]) && seen.length === 6, 'the PS button is the way out of a game, and no button of the game\'s');
                const log0 = lines(padLog);
                assert.strictEqual(log0[0], 'args /dev/bus/usb/001/005 3 84 3 64', 'what the program is started with: the buttons\' interface and its two endpoints');
                assert(!log0.some((l) => /^out /.test(l)), 'nothing is sent to the pad: ' + log0.join(' | '));
                assert(padSaid.some((l) => /gamepad: DualSense Wireless Controller \(054c:0ce6\)/.test(l)), padSaid.join(' | '));
                plugged = false;
                fs.writeFileSync(padLog + '.pull', '');
                await until('the pad gone', () => lines(padLog).indexOf('gone') >= 0 && pad.name === null && padService.status().pad.name === null);
                assert.deepStrictEqual([pad.sony, padService.status().pad.kind], [false, null]);
            });
        } finally {
            pad.stop();
            padService.stop(0);
        }
    }

    /* ---------- a game's sound: the app, the loader and the program that plays it (a stand-in: test/fake-sound.js) ---------- */
    {
        const soundLog = path.join(tmp, 'sound.log'), pcm = () => (fs.existsSync(soundLog + '.pcm') ? fs.readFileSync(soundLog + '.pcm') : Buffer.alloc(0));
        const said = [];
        const service = loader.service.createService({ listen: sock('sound'), nft: null, asSelf: true, exit: false, idleMs: 1e9,
            soundPipe: [process.execPath, path.join(ROOT, 'test', 'fake-sound.js'), soundLog], soundEnv: process.env, soundAgainMs: 30, log: (s) => said.push(s) });
        const states = [];
        const sound = new Sound({ socket: sock('sound'), log, onChange: (s) => states.push(s.step + (s.player ? ' ' + s.player : '')) });
        try {
            await check('sound: the app asks at the emulator\'s 44100 samples a second; what it sends then reaches the program that plays it, whole and in order', async () => {
                assert.strictEqual(sound.write(Buffer.alloc(400, 1)), false, 'sound taken before anybody asked for it');
                sound.start(44100);
                await until('the loader\'s yes', () => sound.ready);
                const sent = [];
                for (let i = 0; i < 20; i++) {
                    const b = Buffer.alloc(2940, i + 1); b.writeUInt32LE(i, 0); sent.push(b); assert(sound.write(b), 'part ' + i + ' not sent'); await sleep(5);
                    // (the stand-in says it waits with the first sound it gets: the second part goes once it has said so)
                    if (!i) await until('the program waiting for the speakers', () => states.indexOf('on waiting') >= 0);
                }
                const all = Buffer.concat(sent);
                await until('all of it', () => pcm().length >= all.length);
                assert(pcm().equals(all), 'what was played is not what was sent');
                await until('playing', () => sound.state.player === 'playing');
                assert.strictEqual(lines(soundLog)[0], 'args ' + loader.sound.DEVICE + ' 44100', 'what the program is started with');
                assert(said.some((l) => /sound: the app sends a game's, 44100 samples a second/.test(l)), said.join(' | '));
                sound.stop();
                await until('the program gone', () => lines(soundLog).indexOf('end') >= 0 && service.status().sound.on === false);
            });
        } finally {
            sound.stop();
            service.stop(0);
        }
    }

    /* ---------- the emulator itself, where this computer can run it ---------- */
    delete process.env.PS1_CORE;
    const core = loader.core;
    const canRun = core.present() && ((process.platform === 'linux' && process.arch === 'x64') || (process.platform === 'win32' && spawnSync('wsl.exe', ['-e', 'true'], { timeout: 30000, windowsHide: true }).status === 0));
    if (!canRun) console.log('skip the emulator itself: loader/ps1-core is a program for x86-64 Linux (this is ' + process.platform + ' ' + process.arch + (process.platform === 'win32' ? ' without WSL' : '') + ')');
    else {
        const how = core.command([]).how, root = process.platform === 'linux' && process.getuid && process.getuid() === 0;
        const padTest = path.join(BUILT_IN, 'Pad_Test.exe');
        await check('emulator (' + how + '): it says what it is, and checks itself: two seconds of the test program as fast as they go, with a picture for each frame', () => {
            let r = core.ask(['--version'], 30000);
            assert(r.ok && /^ps1-core 1 PCSX-ReARMed [0-9a-f]{7,} lightrec$/.test(r.out), r.out + r.err);
            r = core.ask(['--check', '--system', { path: path.join(lib, 'no-bios') }, '--game', { path: padTest }], 60000);
            const m = /^ok ps1-core 1 PCSX-ReARMed [0-9a-f]+: 120 frames in (\d+) ms, (\d+) pictures of 320x240$/.exec(r.out.split('\n').pop());
            assert(r.ok && m && Number(m[2]) >= 118, r.out + ' ' + r.err);
            console.log('     (' + m[1] + ' ms for 2 s of the test program here: ' + Math.round(2000 / Math.max(1, Number(m[1]))) + ' times a PlayStation\'s speed on this computer, which is no head unit)');
            r = core.ask(['--check', '--game', { path: path.join(tmp, 'no-such-game.cue') }], 60000);
            assert(!r.ok && /no-such-game/.test(r.err), 'a game that is not there: ' + r.out + ' ' + r.err);
            r = core.ask(['--free', { path: tmp }], 30000);
            assert(r.ok && Number(r.out) > 0, 'the room in a folder: ' + r.out + r.err);
        });
        const realLib = path.join(tmp, 'real-library'), said = [];
        const service = loader.service.createService({ listen: sock('real'), library: realLib, media: path.join(tmp, 'no-media'), builtIn: BUILT_IN, nft: null, asSelf: true, exit: false, idleMs: 1e9, soundPipe: null,
            coreEnv: root ? { PS1_CORE_ALLOW_ROOT: '1' } : {}, log: (s) => said.push(s) });
        const seen = { pics: [], snd: 0, info: null, figures: [], ends: [], discs: [] };
        const game = () => new Game({ socket: sock('real'), log, onGame: (g) => { seen.info = g; }, onSound: (b) => { seen.snd += b.length; }, onFigures: (t) => seen.figures.push(t), onEnd: (why) => seen.ends.push(why), onDisc: (d) => seen.discs.push(d),
            onPicture: (w, h, px) => { let sum = 0; for (let i = 0; i < px.length; i += 4) sum = (sum + px[i] + px[i + 1] * 3 + px[i + 2] * 7) | 0; seen.pics.push({ w, h, bytes: px.length, sum }); } });
        const card = path.join(realLib, 'saves', 'Pad Test.mcd'), state = path.join(realLib, 'saves', 'Pad Test.state');
        try {
            await check('emulator (' + how + '): Pad Test is played through the loader: 60 pictures a second of 320 x 240, sound, a button that changes the picture, its memory card and where it was left', async () => {
                let g = game();
                g.start('own/Pad_Test.exe', { resume: true, vars: { pcsx_rearmed_frameskip_type: 'disabled' } });
                await until('the game', () => g.step === 'ready' || g.step === 'ended', 1200);
                assert.strictEqual(g.step, 'ready', 'it ended: ' + seen.ends.join(' ') + ' | ' + said.slice(-6).join(' | '));
                assert.deepStrictEqual([seen.info.ok, seen.info.rate, seen.info.resumed, seen.info.card, seen.info.pal], [true, 44100, false, G.CARD_SIZE, false], JSON.stringify(seen.info));
                g.pad(2, 0, 0, 0, 0, 0);
                g.sound(true);
                g.run(true);
                await until('pictures', () => seen.pics.length >= 90, 400);
                const calm = seen.pics[seen.pics.length - 1];
                assert.deepStrictEqual([calm.w, calm.h, calm.bytes], [320, 240, 320 * 240 * 4]);
                g.pad(2, PAD.CROSS | PAD.L1, 0, 0, 0, 0);
                const n = seen.pics.length;
                await until('pictures with the buttons held', () => seen.pics.length >= n + 30, 400);
                // (the frame counter changes every picture: the lit buttons change it far more)
                const lit = seen.pics[seen.pics.length - 1];
                g.pad(2, 0, 0, 0, 0, 0);
                const n2 = seen.pics.length;
                await until('pictures with them let go', () => seen.pics.length >= n2 + 30, 400);
                const dark = seen.pics[seen.pics.length - 1];
                assert(Math.abs(lit.sum - calm.sum) > 3 * Math.max(1, Math.abs(dark.sum - calm.sum)), 'the held buttons do not show: ' + [calm.sum, lit.sum, dark.sum].join(' '));
                await until('sound, and the figures of a second', () => seen.snd > 44100 && seen.figures.length >= 2, 400);
                const t = seen.figures[seen.figures.length - 1];
                assert(t.run === 1 && t.fps > 50 && t.fps < 70 && t.w === 320 && t.h === 240, 'not a PlayStation\'s 60 frames a second: ' + JSON.stringify(t));
                // Start and Select together: the test program writes its memory card
                g.pad(2, PAD.START | PAD.SELECT, 0, 0, 0, 0);
                await until('the memory card', () => fs.existsSync(card) && fs.statSync(card).size === G.CARD_SIZE, 400);
                g.pad(2, 0, 0, 0, 0, 0);
                g.save();
                await until('where the game is', () => fs.existsSync(state) && fs.statSync(state).size > 4000000, 400);
                await g.stop(true);
                assert.deepStrictEqual(seen.ends, [null]);
                await until('the loader knowing it ended', () => service.status().game.on === false, 400);
                g = game();
                g.start('own/Pad_Test.exe', { resume: true });
                await until('the game again', () => g.step === 'ready' || g.step === 'ended', 1200);
                assert(g.step === 'ready' && seen.info.resumed === true, 'not where it was left: ' + JSON.stringify(seen.info) + ' ' + seen.ends.join(' '));
                await g.stop(true);
            });
            // A game comes as a disc, not as a program file: the test program on a disc this makes (tools/disc.js).
            await check('emulator (' + how + '): a disc is played as a game comes: a sheet and its track, started from the disc\'s own boot file; two discs as one game, and the disc changed', async () => {
                const disc = require(path.join(ROOT, 'tools/disc')), exe = fs.readFileSync(padTest);
                disc.write(path.join(realLib, 'games', 'Pad Disc'), 'Pad Disc', exe);
                [1, 2].forEach((n) => disc.write(path.join(realLib, 'games', 'Two Pads'), 'Two Pads (Disc ' + n + ')', exe));
                await until('the loader free again', () => service.status().game.on === false, 400);
                seen.pics.length = 0; seen.ends.length = 0;
                let g = game();
                g.start('car/Pad Disc', { resume: false, vars: { pcsx_rearmed_frameskip_type: 'disabled' } });
                await until('the disc', () => g.step === 'ready' || g.step === 'ended', 1200);
                assert.strictEqual(g.step, 'ready', 'it ended: ' + seen.ends.join(' ') + ' | ' + said.slice(-6).join(' | '));
                assert.deepStrictEqual([seen.info.ok, seen.info.discs, seen.info.disc, seen.info.pal, seen.info.id], [true, 1, 0, false, 'PADTESTEX'], JSON.stringify(seen.info));
                g.pad(2, 0, 0, 0, 0, 0);
                g.run(true);
                await until('pictures from the disc', () => seen.pics.length >= 90, 400);
                const calm = seen.pics[seen.pics.length - 1];
                assert.deepStrictEqual([calm.w, calm.h], [320, 240]);
                g.pad(2, PAD.CROSS | PAD.L1, 0, 0, 0, 0);
                const n = seen.pics.length;
                await until('pictures with the buttons held', () => seen.pics.length >= n + 30, 400);
                const lit = seen.pics[seen.pics.length - 1];
                g.pad(2, 0, 0, 0, 0, 0);
                const n2 = seen.pics.length;
                await until('pictures with them let go', () => seen.pics.length >= n2 + 30, 400);
                const dark = seen.pics[seen.pics.length - 1];
                assert(Math.abs(lit.sum - calm.sum) > 3 * Math.max(1, Math.abs(dark.sum - calm.sum)), 'the held buttons do not show: ' + [calm.sum, lit.sum, dark.sum].join(' '));
                await g.stop(false);
                await until('the loader free again', () => service.status().game.on === false, 400);
                g = game();
                g.start('car/Two Pads', { resume: false });
                await until('the game of two discs', () => g.step === 'ready' || g.step === 'ended', 1200);
                assert.strictEqual(g.step, 'ready', 'it ended: ' + seen.ends.join(' ') + ' | ' + said.slice(-6).join(' | '));
                assert.deepStrictEqual([seen.info.discs, seen.info.disc], [2, 0], JSON.stringify(seen.info));
                g.run(true);
                g.disc(1);
                await until('the second disc', () => seen.discs.length === 1, 400);
                assert.deepStrictEqual(seen.discs[0], { disc: 1, discs: 2 });
                const n3 = seen.pics.length;
                await until('pictures after the change', () => seen.pics.length >= n3 + 30, 400);
                await g.stop(false);
            });
            // Most games are kept as .chd files: the same disc as one (tools/chd.js), compressed hunk by hunk.
            await check('emulator (' + how + '): a .chd is played: the disc compressed as a CHD of a CD is (hunks of eight sectors, the compressed map, the track\'s description), read with each hunk\'s checksum', async () => {
                const disc = require(path.join(ROOT, 'tools/disc')), chd = require(path.join(ROOT, 'tools/chd'));
                const raw = disc.discOf(fs.readFileSync(padTest)), packed = chd.chdOf(raw);
                assert(packed.length < raw.length / 10 && packed.slice(0, 8).toString('latin1') === 'MComprHD', 'not compressed: ' + packed.length + ' of ' + raw.length);
                put(path.join(realLib, 'games', 'Pad CHD', 'Pad CHD.chd'), packed);
                await until('the loader free again', () => service.status().game.on === false, 400);
                seen.pics.length = 0; seen.ends.length = 0;
                const g = game();
                g.start('car/Pad CHD', { resume: false, vars: { pcsx_rearmed_frameskip_type: 'disabled' } });
                await until('the .chd', () => g.step === 'ready' || g.step === 'ended', 1200);
                assert.strictEqual(g.step, 'ready', 'it ended: ' + seen.ends.join(' ') + ' | ' + said.slice(-6).join(' | '));
                assert.deepStrictEqual([seen.info.ok, seen.info.discs, seen.info.id], [true, 1, 'PADTESTEX'], JSON.stringify(seen.info));
                g.pad(2, 0, 0, 0, 0, 0);
                g.run(true);
                await until('pictures from the .chd', () => seen.pics.length >= 90, 400);
                const calm = seen.pics[seen.pics.length - 1];
                assert.deepStrictEqual([calm.w, calm.h], [320, 240]);
                // (the test program draws its screen only when its file came off the disc whole: a held button shows)
                g.pad(2, PAD.CIRCLE | PAD.R1, 0, 0, 0, 0);
                const n = seen.pics.length;
                await until('pictures with the buttons held', () => seen.pics.length >= n + 30, 400);
                const lit = seen.pics[seen.pics.length - 1];
                g.pad(2, 0, 0, 0, 0, 0);
                const n2 = seen.pics.length;
                await until('pictures with them let go', () => seen.pics.length >= n2 + 30, 400);
                const dark = seen.pics[seen.pics.length - 1];
                assert(Math.abs(lit.sum - calm.sum) > 3 * Math.max(1, Math.abs(dark.sum - calm.sum)), 'the held buttons do not show: ' + [calm.sum, lit.sum, dark.sum].join(' '));
                await g.stop(false);
            });
        } finally { service.stop(0); }
    }
    process.env.PS1_CORE = STAND_IN;

    /* ---------- the MGU Store: mgu-repo.json and store/ (the Store's docs/PUBLISHING.md, "Repo tree") ---------- */
    const json = (rel) => JSON.parse(fs.readFileSync(path.join(ROOT, rel), 'utf8'));
    const SEMVER = /^\d+\.\d+\.\d+$/, relPath = (p) => typeof p === 'string' && !!p && !path.isAbsolute(p) && p.split('/').indexOf('..') < 0;
    const spec = json('app/app.json');
    const GAME_FILE = /\.(cue|bin|chd|pbp|iso|img|mdf|mds|ccd|sub|m3u|zip|mcd|state|rom)$/i;
    let entry = null, output = null, members = [];
    await check('store: mgu-repo.json lists the app with a build script and a committed output', () => {
        const repo = json('mgu-repo.json');
        assert(repo.schema === 1 && Array.isArray(repo.components) && repo.components.length === 1, 'schema 1 with one component');
        entry = repo.components[0];
        assert.strictEqual(entry.id, spec.id);
        assert(/^[a-z0-9]+_[a-z0-9_]+$/.test(entry.id), 'the id has a prefix of its own: ' + entry.id);
        assert(entry.kind === 'app' && relPath(entry.path), 'kind app and a path in the repository');
        const b = entry.build;
        assert(b && relPath(b.node) && b.python === undefined && fs.existsSync(path.join(ROOT, b.node)), 'build.node names a script in the repository');
        assert(Array.isArray(b.args) && b.args.every((a) => typeof a === 'string') && !b.network && !b.sdk, 'args are strings; no network, no SDK folder');
        // (with "shared", an install downloads the app's folder, these and the script, not the whole repository)
        assert(Array.isArray(b.shared) && b.shared.length && b.shared.every((f) => relPath(f) && fs.existsSync(path.join(ROOT, f))), 'build.shared names files in the repository');
        assert(Array.isArray(entry.mguHmi) && entry.mguHmi.length && entry.mguHmi.every((h) => h === 'ID7' || h === 'ID8'), 'mguHmi');
        assert(Array.isArray(entry.needs) && entry.needs.every((n) => /^[a-z][a-z0-9-]*$/.test(n)), 'needs: capabilities');
        assert(Object.keys(entry.requires).every((k) => k !== entry.id && SEMVER.test(entry.requires[k])), 'requires: ids to x.y.z versions');
    });
    await check('store: store/app.json is this version of the app, with a title, a description and an icon', () => {
        const m = json(path.join(entry.path, 'app.json'));
        assert.strictEqual(m.id, entry.id);
        assert.strictEqual(m.version, spec.version, 'store/ is version ' + m.version + ', app/app.json ' + spec.version + ': run "npm run build:store"');
        assert(SEMVER.test(m.version) && m.title === spec.title && m.description === spec.description && m.description.length > 20);
        const icon = fs.readFileSync(path.join(ROOT, entry.path, 'icon.png'));
        assert(icon.slice(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && icon.length <= 128 << 10, 'icon.png: a PNG of at most 128 KiB');
        assert(icon.readUInt32BE(16) === 140 && icon.readUInt32BE(20) === 140, 'icon.png is 140 x 140');
        assert(icon.equals(fs.readFileSync(path.join(ROOT, 'app/icon.png'))), 'it is the app\'s own icon');
        const fill = (t) => t.replace(/\{id\}/g, entry.id).replace(/\{version\}/g, m.version).replace(/\{dir\}/g, entry.path);
        output = fill(entry.build.output);
        assert(relPath(output) && fs.existsSync(path.join(ROOT, output)), 'the build\'s output ' + output + ' is in the repository');
        assert.deepStrictEqual(fs.readdirSync(path.join(ROOT, entry.path)).filter((f) => /\.tgz$/.test(f)), [path.basename(output)], 'one package in store/');
    });
    await check('store: the package is an OAP package of that id and version, without an SDK, a game, a BIOS or an emulator', () => {
        members = unpack(fs.readFileSync(path.join(ROOT, output)));
        assert(members.length > 50 && members.every((m) => m.name.indexOf('package/') === 0 && m.name.indexOf('..') < 0), 'its files are under package/');
        const bad = members.filter((m) => /node_modules|oap-sdk\/|ps1-core/i.test(m.name) || GAME_FILE.test(m.name) || /\.exe$/i.test(m.name)).map((m) => m.name);
        assert(!bad.length, 'must not be published: ' + bad.join(' '));
        assert(members.every((m) => m.data.length < 2 << 20), 'a file of more than 2 MB in an app without games');
        const pkg = JSON.parse(members.find((m) => m.name === 'package/package.json').data.toString());
        assert(pkg.name === entry.id && pkg.version === spec.version && pkg.main === 'javascript/app.js', pkg.name + '@' + pkg.version);
        assert.deepStrictEqual(pkg.mguHmi, entry.mguHmi);
        assert.strictEqual(pkg.license, 'MIT', 'the app has no emulator in it: what it holds is under one licence');
        const text = (n) => members.find((m) => m.name === 'package/javascript/' + n).data.toString().replace(/\r\n/g, '\n');
        const norm = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
        assert(text('LICENSE') === norm('LICENSE') && text('NOTICE') === norm('NOTICE') && /GNU General Public License/.test(text('NOTICE')) && /PCSX-ReARMed/.test(text('NOTICE')), 'LICENSE and NOTICE are the repository\'s');
        assert.strictEqual(spawnSync(process.execPath, [path.join(ROOT, 'tools/licenses.js'), '--check']).status, 0, 'a licence text in app/ or loader/ is not what tools/licenses.js writes');
        ['package/rhmiData/application.json', 'package/manifest.json', 'package/permissions.json', 'package/javascript/kit/mgu.js'].forEach((n) => assert(members.some((m) => m.name === n), n + ' is missing'));
        // the head unit generates the oap-sdk module for a package whose javascript asks for it and ships none
        assert(/require\(['"]oap-sdk['"]\)/.test(members.find((m) => m.name === 'package/javascript/kit/mgu.js').data.toString()));
    });
    await check('store: the package holds this app/ (else: npm run build:store)', () => {
        const inPkg = (n) => { const m = members.find((x) => x.name === 'package/javascript/' + n); assert(m, n + ' is not in the package'); return m.data; };
        const mine = fs.readdirSync(path.join(ROOT, 'app')).filter((f) => /\.js$/.test(f) || f === 'LICENSE' || f === 'NOTICE');
        assert(mine.length >= 14, 'app/ has only ' + mine.join(' '));
        mine.forEach((f) => assert(inPkg(f === 'main.js' ? 'app.js' : f).equals(fs.readFileSync(path.join(ROOT, 'app', f))), 'app/' + f + ' changed since the package was built'));
        const rt = JSON.parse(inPkg('kit/app-spec.json').toString());
        ['id', 'title', 'version', 'screens', 'settings', 'config'].forEach((k) => assert.deepStrictEqual(rt[k], spec[k], 'app/app.json "' + k + '" changed since the package was built'));
    });
    await check('store: the PS1 game loader is listed as a tool the Store can pack: its files and units are there, the emulator and its licences among them', () => {
        const repo = json('mgu-repo.json');
        assert(Array.isArray(repo.tools) && repo.tools.length === 1, 'one tool');
        const tool = repo.tools[0], c = json(path.join(tool.path, 'component.json'));
        assert(/^[a-z0-9][a-z0-9_-]{0,63}$/.test(tool.id) && tool.id !== spec.id && relPath(tool.path) && tool.build === undefined, 'its entry');
        assert(c.id === tool.id && c.kind === 'tool' && SEMVER.test(c.version) && c.build === undefined, 'component.json names ' + tool.id + ', a tool with a version and no build step');
        assert.strictEqual(c.version, loader.service.VERSION, 'the service says another version than component.json');
        assert(tool.optional === true && tool.uninstallable === true && Array.isArray(tool.mguHmi), 'optional, removable, for named head units');
        assert(Object.keys(c.requires).every((k) => k !== c.id && SEMVER.test(c.requires[k])) && c.requires['mgu-deploy'], 'requires the deploy tool its "deactivate" needs');
        const inFolder = (rel) => relPath(rel) && fs.existsSync(path.join(ROOT, tool.path, rel));
        c.files.forEach((f) => assert(relPath(f.path) && /^[0-7]{3,4}$/.test(f.mode) && inFolder(f.from || f.path), 'file ' + JSON.stringify(f)));
        c.units.forEach((u) => assert(/^[A-Za-z0-9@_.-]+\.(service|socket)$/.test(u.name) && inFolder(u.from || u.name), 'unit ' + JSON.stringify(u)));
        const paths = c.files.map((f) => f.path), units = c.units.map((u) => u.name);
        // every .js the service loads is installed with it, and every licence text beside it
        fs.readdirSync(path.join(ROOT, tool.path)).filter((f) => /\.js$/.test(f) || /^(LICENSE|COPYING|NOTICE)/.test(f)).forEach((f) => assert(paths.indexOf(f) >= 0, f + ' is not among the files'));
        assert(paths.indexOf(c.check[0]) >= 0 && c.deactivate[0] === 'node' && paths.indexOf(c.deactivate[1]) >= 0, 'check and deactivate are files of the tool');
        c.enable.forEach((e) => assert(units.indexOf(e.unit) >= 0, 'enabled: ' + e.unit));
        c.restart.forEach((u) => assert(units.indexOf(u) >= 0, 'restarted: ' + u));
        // a program of the tool's that crashes must not take the head unit with it: each is named
        ['ps1-core', 'ps1-usbpipe', 'ps1-sound'].forEach((p) => { assert(c.crashNames.indexOf(p) >= 0, p + ' is not among crashNames'); assert(c.files.some((f) => f.path === p && f.mode === '0755'), p + ' is not installed as a program'); });
        // the units run what the Store installs, where it installs it
        const unitText = (n) => fs.readFileSync(path.join(ROOT, tool.path, c.units.find((u) => u.name === n).from), 'utf8');
        const svc = unitText(tool.id + '.service'), sockUnit = unitText(tool.id + '.socket');
        ['service.js', 'cleanup.js'].forEach((f) => assert(svc.indexOf('/var/opt/' + tool.id + '/current/' + f) >= 0, 'the service unit runs ' + f));
        assert(/^LimitCORE=1$/m.test(svc) && !/^WantedBy=/m.test(svc), 'the service: no core files, and not started at boot');
        const SOCKET = require(path.join(ROOT, 'app/phone')).SOCKET;
        assert(sockUnit.indexOf('ListenStream=' + SOCKET) >= 0 && /^SocketMode=0600$/m.test(sockUnit), 'the socket is the one the app asks at, root\'s alone until sockgroup.js opens it to the app');
        ['app/library', 'app/game', 'app/pad', 'app/sound'].forEach((m) => assert.strictEqual(require(path.join(ROOT, m)).SOCKET, SOCKET, m + ' asks at another socket'));
        assert.strictEqual(spec.config.loaderSocket, SOCKET);
        assert.strictEqual(G.APP, spec.id, 'the loader looks for another app');
        // the three programs: for the head unit's processor, and the two that need no library of the head unit's need none
        const elf = (name) => { const b = fs.readFileSync(path.join(ROOT, tool.path, name));
            assert(b.slice(0, 4).equals(Buffer.from([0x7f, 0x45, 0x4c, 0x46])) && b[4] === 2 && b[5] === 1 && b.readUInt16LE(18) === 0x3e, name + ' is not a 64-bit x86 Linux program');
            const heads = b.readUInt32LE(32), headSize = b.readUInt16LE(54), headCount = b.readUInt16LE(56), kinds = [];
            for (let i = 0; i < headCount; i++) kinds.push(b.readUInt32LE(heads + i * headSize));
            return { size: b.length, needsLoader: kinds.indexOf(3) >= 0 }; };
        assert.strictEqual(elf('ps1-core').needsLoader, false, 'ps1-core needs libraries of the head unit\'s: build it with core/build.js (static, musl)');
        assert.strictEqual(elf('ps1-usbpipe').needsLoader, false, 'ps1-usbpipe needs libraries: build it with tools/build-usbpipe.js');
        assert.strictEqual(elf('ps1-sound').needsLoader, true, 'ps1-sound reaches the head unit\'s sound library through the C library\'s loader');
        // the test program is one, and nothing else is in the loader's games folder
        assert.deepStrictEqual(fs.readdirSync(BUILT_IN), ['Pad_Test.exe']);
        const padTest = fs.readFileSync(path.join(BUILT_IN, 'Pad_Test.exe'));
        assert(padTest.slice(0, 8).toString('latin1') === 'PS-X EXE' && padTest.length % 2048 === 0 && padTest.length <= 65536 && paths.indexOf('games/Pad_Test.exe') >= 0, 'Pad_Test.exe: build it with tools/build-padtest.js');
        // the emulator's licences, as its source carries them
        assert(/GNU GENERAL PUBLIC LICENSE\s+Version 3/.test(fs.readFileSync(path.join(ROOT, tool.path, 'COPYING.GPL-3'), 'utf8')) && /Version 2, June 1991/.test(fs.readFileSync(path.join(ROOT, tool.path, 'COPYING.GPL-2'), 'utf8')) &&
            /LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/.test(fs.readFileSync(path.join(ROOT, tool.path, 'COPYING.LGPL-2.1'), 'utf8')) && /LESSER GENERAL PUBLIC LICENSE\s+Version 3/.test(fs.readFileSync(path.join(ROOT, tool.path, 'COPYING.LGPL-3'), 'utf8')));
        assert.strictEqual(c.license, 'GPL-3.0-or-later');
    });
    await check('store: the on-unit build passes with only the files an install downloads, and says what is wrong without the package', () => {
        const copy = fs.mkdtempSync(path.join(os.tmpdir(), 'ps1-store-'));
        const copyIn = (rel) => {
            const from = path.join(ROOT, rel), to = path.join(copy, rel);
            if (fs.statSync(from).isDirectory()) { mkdirs(to); fs.readdirSync(from).forEach((f) => copyIn(rel + '/' + f)); return; }
            mkdirs(path.dirname(to));
            fs.writeFileSync(to, fs.readFileSync(from));
        };
        [entry.path].concat(entry.build.shared, [entry.build.node]).forEach(copyIn);
        const args = entry.build.args.map((a) => a.replace(/\{id\}/g, entry.id).replace(/\{version\}/g, spec.version).replace(/\{dir\}/g, entry.path));
        const run = () => spawnSync(process.execPath, [entry.build.node].concat(args), { cwd: copy, encoding: 'utf8' });
        let r = run();
        assert(r.status === 0 && fs.statSync(path.join(copy, output)).isFile(), 'the build failed: ' + r.stdout + r.stderr);
        fs.unlinkSync(path.join(copy, output));
        r = run();
        assert(r.status === 1 && /build:store/.test(r.stderr), 'no clear failure without the package: ' + r.status + ' ' + r.stderr);
        rmrf(copy);
    });
    await check('repository: no game, no BIOS, no memory card and no SDK is among the files git would take', () => {
        const r = spawnSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' });
        if (r.status !== 0) { console.log('     (no git here: not checked)'); return; }
        const files = r.stdout.split('\n').filter(Boolean);
        assert(files.length > 60, 'only ' + files.length + ' files');
        const bad = files.filter((f) => (GAME_FILE.test(f) && !/^store\/[a-z0-9_]+@[0-9.]+\.tgz$/.test(f)) || /oap-sdk|node_modules|\.mgu$/.test(f) || (/\.exe$/i.test(f) && f !== 'loader/games/Pad_Test.exe'));
        assert(!bad.length, 'must not be in the repository: ' + bad.join(' '));
    });
    await check('app: one drawn screen, the game\'s, and every picture goes to it; a menu of four rows before it; every setting the app asks for is one it has', () => {
        assert.deepStrictEqual(spec.screens.filter((s) => s.kind === 'canvas').map((s) => s.name), ['GAME']);
        const main = fs.readFileSync(path.join(ROOT, 'app/main.js'), 'utf8');
        const to = (main.match(/ui\.image\('[A-Z_]+'/g) || []).filter((v, i, all) => all.indexOf(v) === i);
        assert.deepStrictEqual(to, ['ui.image(\'GAME_GFX\''], 'a picture for another screen');
        assert(!/ui\.open\('(?!MAIN'|GAME'|SETTINGS')/.test(main), 'a screen opened that is not the menu, the game\'s, or the HMI\'s own of the settings');
        assert.deepStrictEqual(spec.screens[0].items.map((it) => it[1]), ['BTN_PLAY', 'BTN_GAMES', 'BTN_ADD', 'BTN_SET', 'MENU_INFO'], 'the menu\'s rows');
        spec.screens[0].items.filter((it) => it[0] === 'button').forEach((it) => assert(main.indexOf('ui.onClick(\'' + it[1] + '\'') >= 0, it[1] + ' does nothing'));
        const bar = spec.screens.find((s) => s.name === 'GAME').buttons.map((b) => b[0]);
        assert.deepStrictEqual(bar, ['BTN_START', 'BTN_CIRCLE', 'BTN_CROSS', 'BTN_SELECT']);
        assert(main.indexOf('const BAR = [' + bar.map((b) => '\'' + b + '\'').join(', ') + '];') >= 0, 'main.js draws the touch buttons in another order than app.json has them');
        bar.forEach((b) => assert(require(path.join(ROOT, 'app/controls')).BAR[b] && require(path.join(ROOT, 'app/controls')).BAR_NAV[b], b + ' is no button of controls.js'));
        const keys = spec.settings.map((s) => s.key);
        const asked = (main.match(/settings\.get\('([A-Za-z]+)'\)/g) || []).map((m) => m.slice(14, -2)).filter((k, i, all) => all.indexOf(k) === i);
        asked.forEach((k) => assert(keys.indexOf(k) >= 0, 'main.js asks for the setting "' + k + '", which app.json does not have'));
        keys.forEach((k) => assert(asked.indexOf(k) >= 0, 'app.json has the setting "' + k + '", which main.js never asks for'));
        const dflt = {}; spec.settings.forEach((s) => { dflt[s.key] = s.default; });
        assert.deepStrictEqual([dflt.width, dflt.pad, dflt.padKind, dflt.press, dflt.turnR, dflt.turnL, dflt.parkedOnly, dflt.sound, dflt.resume], ['tv', true, 'dualshock', 'cross', 'circle', 'start', true, true, true]);
        spec.settings.filter((s) => s.type === 'choice').forEach((s) => assert(s.options.some((o) => o[0] === s.default), s.key + ': its first value is none of its choices'));
        // "Picture width": the four widths picture.js knows, in its order
        assert.deepStrictEqual(spec.settings.find((s) => s.key === 'width').options.map((o) => o[0]), picture.MODES);
        assert(/picture\.size\(/.test(main) && /picture\.across\(/.test(main), 'main.js does not go by picture.js');
        // every option of the emulator's the app sets is one the loader lets through
        const vars = (main.match(/pcsx_rearmed_[a-z0-9_]+/g) || []).filter((v, i, all) => all.indexOf(v) === i);
        assert(vars.length >= 5 && vars.every((v) => /^pcsx_rearmed_[a-z0-9_]{1,48}$/.test(v)), vars.join(' '));
        assert.strictEqual(spec.loggingId, 'OACB', 'the logging id is this app\'s own (OAA6 is the NES app\'s, OACA the SNES app\'s)');
    });
    await check('code: every file of the app, the loader and the tools is code this Node reads (the head unit\'s is Node 8), and has this project\'s names in it, not its predecessors\'', () => {
        const files = ['app', 'loader', 'tools', 'core', 'test'].reduce((all, d) => all.concat(fs.readdirSync(path.join(ROOT, d)).filter((f) => /\.js$/.test(f)).map((f) => path.join(ROOT, d, f))), []);
        assert(files.length > 40, 'only ' + files.length + ' files found');
        files.forEach((f) => { const r = spawnSync(process.execPath, ['--check', f]); assert.strictEqual(r.status, 0, path.relative(ROOT, f) + ': ' + String(r.stderr).split('\n').slice(0, 5).join(' ')); });
        // ...and every file of the project one of them asks for is there (a tool taken over from a predecessor asked
        // for one that is not, and nothing said so). The app's "./kit/..." is the kit's, put beside it when it is built.
        const there = (p) => [p, p + '.js', p + '.json'].some((q) => fs.existsSync(q) && fs.statSync(q).isFile());
        let asked = 0;
        files.forEach((f) => {
            const t = fs.readFileSync(f, 'utf8'), wants = [];
            t.replace(/require\('(\.\.?\/[^']+)'\)/g, (m, rel) => { if (!/^\.\/kit\//.test(rel)) wants.push(path.resolve(path.dirname(f), rel)); return m; });
            t.replace(/require\(path\.join\(ROOT, ((?:'[^']+'(?:, )?)+)\)\)/g, (m, parts) => { wants.push(path.join.apply(path, [ROOT].concat(parts.split(/, /).map((s) => s.slice(1, -1))))); return m; });
            wants.forEach((p) => assert(there(p), path.relative(ROOT, f) + ' asks for ' + path.relative(ROOT, p) + ', which is not there'));
            asked += wants.length;
        });
        assert(asked > 50, 'only ' + asked + ' such files were looked for');
        const texts = files.filter((f) => f !== __filename).concat(['app/app.json', 'loader/component.json', 'mgu-repo.json', 'package.json', 'store/app.json', 'NOTICE', 'README.md', 'loader/README.md', '.gitignore', '.gitattributes', '.gitmodules',
            'loader/systemd/clucraft-ps1-loader.socket', 'loader/systemd/clucraft-ps1-loader.service', 'core/ps1_core.c'].map((f) => path.join(ROOT, f)));
        texts.forEach((f) => { const t = fs.readFileSync(f, 'utf8'); ['clucraft_nes', 'clucraft_snes', 'clucraft-nes-loader', 'clucraft-snes-loader', 'NES_LOADER_SOCK', '"OAA6"', '"OACA"', 'ps19x', 'Ps19x', 'snes9x', '.sfc', 'Super Famicom', 'snes-core', 'nes-usbpipe', 'snes-usbpipe', 'snes-sound'].forEach((w) => assert(t.replace(/SNES_LOADER_SOCK/g, '').indexOf(w) < 0, path.relative(ROOT, f) + ' has "' + w + '" in it')); });
    });

    rmrf(tmp);
    console.log(failed ? failed + ' failed' : 'ps1: all ok');
    process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
