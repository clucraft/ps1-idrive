'use strict';
/**
 * PS1 - PlayStation games on the iDrive, for when you're parked (setting "Parked only", on by default).
 *
 * The emulator is PCSX-ReARMed with the lightrec recompiler (GPL: NOTICE in this folder says where its source
 * is). A PlayStation is too much for the head unit's Node 8, and its games are too big for an app's folder, so
 * neither is in this app: the PS1 game loader, a small service installed beside it ("PS1 game loader" in the MGU
 * Store; loader/ in the repository), keeps the games and runs the emulator as a program of its own (ps1-core;
 * core/ in the repository). The app asks the loader for the list of games (library.js) and for a game (game.js),
 * and from then on talks to the emulator: the gamepad goes in, pictures and sound come out (corelink.js).
 * Each picture is the console's own, 320 x 240 for most games, handed to the GPU renderer as a pixel image and
 * shown as high as the screen and as wide as the setting "Picture width" says (picture.js). The sound goes back
 * to the loader, which plays it into the head unit's sound mixer (sound.js), and the head unit's audio manager is
 * asked to put that on the speakers (caraudio.js): setting "Sound".
 *
 * Screens:
 *   MAIN  the main menu, an HMI list of four: Continue, Games, Add games from a phone, Settings. The last
 *         opens the HMI's own screen of the settings (SETTINGS, the kit's): a finger works on its rows,
 *         so they can be reached whatever steers the drawn screen.
 *   GAME  the one drawn screen ("chrome": false). It shows the game on the whole screen, or, while no
 *         game is on it, three pages under a row of tabs (tabs.js): Games, a shelf of cards to pick from, each
 *         with its cover (covers.js); Add games, a QR code for the page the PS1 game loader opens on the car
 *         Wi-Fi (addpage.js, phone.js), and what came in; Settings. BACK (the HMI's own) returns to the menu. All of it is on this one screen because
 *         the GPU renderer draws one screen of an app, and on a car a second drawn screen stayed empty (the NES
 *         app's finding). The tabs are steered by the controller, a USB gamepad, and the four buttons on the
 *         touchscreen: a finger on the page itself does not reach an app that draws pixel pictures.
 *
 * Games are disc images: a .chd or .pbp, a .cue with its .bin files, or a .zip of those. They are sent from a
 * phone (the tab "Add games"), or are in a folder "ps1" on a USB stick; one small test program comes with the
 * loader (Pad Test). A game of several discs is one game; its disc is changed on the tab "Games". A game's
 * cover is the loader's too: the phone's page sends it after the game, a game on a USB stick may bring a .png of
 * its name, and the app asks the loader for it when the game's card comes on screen (library.js: picture). A game
 * without one has a tile of its own on its card.
 *
 * Controls: a USB gamepad is how this is played (setting "USB gamepad", on at first; pad.js; the PS1 game
 * loader reads it): an Xbox pad's buttons, triggers and sticks are the PlayStation pad's, by where they are, a
 * PlayStation 5 pad's are its own, and both sticks pressed in together, or the Xbox or PS button, leave the game
 * for the list of games. The iDrive
 * controller (controls.js) gives one direction at a time, one held button and taps: push for the D-pad, press and
 * the two turn directions for buttons the settings name; Start, Circle, Cross and Select are also buttons on the
 * touchscreen, beside the picture (those of them that have room there). That steers the tabs and is enough for a slow game, and for little else.
 *
 * The game runs only while GAME is on screen - and, with "Parked only" (the default), while the car stands.
 * Whenever it stops (BACK, MENU, a popup or call, driving off, the app closing) the emulator holds the game and
 * writes where it stands, and Continue carries on from there; a game left alone for five minutes is put away, and
 * is loaded again when it is wanted. The memory card is the game's own (one a game) and is written whenever the
 * game saves to it.
 *
 * How fast it runs is the question this app's first versions are there to answer, so it says: beside the
 * picture, and in the log every ten seconds a game runs (the one thing that can be read off a car with cat):
 *   ps1: 10 s of Pad Test: 60.0 of 60 frames a second, 41% of a processor core, late 0, fell behind 0; pictures 600, not taken 0, shown 598, a call 0.31 ms; picture 320x240; sound lost 0
 * "frames a second" and the share of a processor core are the emulator's own count (a recompiled PlayStation,
 * its graphics and sound; 100% is all one of the head unit's four cores can do). "late" are frames begun more
 * than a frame's time behind, "fell behind" the times it gave up catching up. "not taken" are pictures the
 * emulator made and this app did not fetch in time; "a call" is what this app does each time the screen asks for
 * a frame.
 */
const mgu = require('./kit/mgu');
const { Recorder, setImage } = require('./kit/record');
const { HMI7 } = require('./kit/display');
const Parked = require('./kit/parked');
const { Controls } = require('./controls');
const { Library, mb } = require('./library');
const { Game } = require('./game');
const { Phone } = require('./phone');
const { Pad, XPAD, wantsOut } = require('./pad');
const picture = require('./picture');
const { Tabs } = require('./tabs');
const { Covers } = require('./covers');
const { cards } = require('./cards');
const addpage = require('./addpage');
const { Sound } = require('./sound');
const { createCarAudio } = require('./caraudio');
const path = require('path');

const W = 1600, H = 520, IMG = 1;
// (in this order on the screen: beside a picture of a TV's shape there is room for the first three)
const BAR = ['BTN_START', 'BTN_CIRCLE', 'BTN_CROSS', 'BTN_SELECT'];
const KEEP_MS = 120000;                             // while playing: where the game stands is written this often
const IDLE_MS = 300000;                             // a game held this long is put away (it is loaded again when wanted)
const LOG_MS = 10000;                               // while playing: the line about the speed this often
const LIST_MS = 4000;                               // while a list of games shows: the loader is asked this often
const HELD_MS = 400, AGAIN_MS = 110;                // a gamepad's D-pad held on the tabs: it moves on after, and then every
const PAGE_H = 548;                                 // the tabs' page is laid out this high at least (tabs.js: a card, and where the focus is in the list)
const ACCENT = '#2a5bd7';                           // this app's colour on the tabs (the NES app's is red, the SNES app's violet)
const NAMES = { cross: 'Cross', circle: 'Circle', square: 'Square', triangle: 'Triangle', l1: 'L1', r1: 'R1', start: 'Start', select: 'Select' };
const C = { bg: '#000000', text: '#e8eaed', dim: '#8c939c', key: '#ffffff', btn: '#1a1e24', edge: '#4a525c', lit: ACCENT, good: '#7ddc8a', bad: '#ff8f8f' };
/** milliseconds on a monotonic clock (the wall clock can jump: GPS / network time sync) */
function mono() { const t = process.hrtime(); return t[0] * 1000 + t[1] / 1e6; }

mgu.run({
    async start(ctx) {
        const { ui, settings, log } = ctx;
        const config = ctx.spec.config || {};
        const socket = process.env.PS1_LOADER_SOCK || config.loaderSocket;

        /* ---------- parked only (setting, on by default): the game waits while the car drives ---------- */
        const parked = Parked.watch(ctx, log);
        const driving = () => settings.get('parkedOnly') !== false && parked.moving();

        /* ---------- what there is ---------- */
        let emu = null;                  // the emulator with a game in it, or on its way to one (game.js)
        let game = null;                 // that game (a library entry)
        let err = null;                  // what went wrong, for the menu
        let starting = false, going = false;
        let view = 'games';              // what the game's screen shows: 'play' (the game), or a page of the tabs: 'games', 'add', 'settings'
        let frames = 0;                  // pictures of this game shown so far
        let keptT = 0, idleT = 0;
        let figures = null;              // the emulator's last second, for the panel beside the picture
        let pageKey = null, addRec = null;   // the tabs as they were last drawn, and what they were drawn from
        const pic = { px: null, w: 0, h: 0, fresh: false };

        /* ---------- the games: the loader has them (library.js) ---------- */
        // (libRev counts up when the games found are others than before: the drawn list follows it)
        let libRev = 0;
        const lib = new Library({ socket, dataDir: ctx.dataDir, log, onChange: () => { libRev++; pageKey = null; menu(); } });

        /* ---------- the emulator's options, from the settings ---------- */
        // (asked for when a game starts, and told again whenever a setting changes while one runs: those marked
        // "next start" in the settings are read by the emulator only when it starts)
        const vars = () => ({
            pcsx_rearmed_frameskip_type: settings.get('skip') === 'off' ? 'disabled' : 'auto',
            // A picture with twice the lines (some games' menus) as it is, or shrunk by the emulator to the plain
            // size: a quarter of the bytes to hand over, and blurred.
            pcsx_rearmed_scale_hires: settings.get('hires') === 'shrink' ? 'enabled' : 'disabled',
            pcsx_rearmed_dithering: settings.get('dither') === false ? 'disabled' : 'enabled',
            pcsx_rearmed_neon_enhancement_enable: settings.get('sharp') === true ? 'enabled' : 'disabled',
            pcsx_rearmed_gpu_thread_rendering: settings.get('threads') === 'on' ? 'enabled' : settings.get('threads') === 'off' ? 'disabled' : 'auto',
            pcsx_rearmed_bios: settings.get('bios') === 'hle' ? 'HLE' : 'auto',
            pcsx_rearmed_drc: settings.get('cpu') === 'slow' ? 'disabled' : 'enabled',
        });
        const digital = () => settings.get('padKind') === 'digital';

        /** the emulator `which` ended (why: a sentence when it was not asked to) */
        function ended(which, why) {
            if (emu !== which) return;
            emu = null;
            if (why) { err = (game ? game.title : 'The game') + ': ' + why; log.warn('ps1: ' + err); }
            game = null; frames = 0; figures = null;
            if (view === 'play') show('games');
            sync(); menu();
            lib.refresh();
        }

        /** Put a game into the emulator and show it. fresh: from power-on, not from where it was left. */
        async function play(g, fresh) {
            if (starting || !g) return;
            if (driving()) { menu(); return; }
            starting = true; err = null;
            try {
                // the game in the emulator goes first: it writes where it stands, and leaves
                if (emu) { const old = emu; emu = null; game = null; sync(); await old.stop(true); }
                frames = 0; figures = null; pic.w = pic.h = 0; pic.px = null; pic.fresh = false;
                const t0 = mono();
                const mine = new Game({
                    socket, log,
                    onGame: (info) => {
                        if (emu !== mine) return;
                        log.info('ps1: ' + g.title + (info.resumed ? ' (carrying on)' : ' (from power-on)') + ': disc ' + (info.id || '?') + ', ' + (info.pal ? 'PAL' : 'NTSC') + ', ' +
                            Number(info.fps).toFixed(2) + ' fps, sound ' + info.rate + ' Hz, ' + info.discs + ' disc(s), memory card ' + info.card + ' bytes; loaded in ' + (mono() - t0).toFixed(0) + ' ms');
                        sync();
                    },
                    // (the pixels stay as they are until the picture after the next has begun to arrive: corelink.js)
                    onPicture: (w, h, px) => { if (emu === mine) { pic.w = w; pic.h = h; pic.px = px; pic.fresh = true; } },
                    onSound: (bytes) => { if (emu === mine && sound.ready) sound.write(bytes); },
                    onFigures: (t) => { if (emu === mine) tally(t); },
                    onDisc: () => { pageKey = null; },
                    onEnd: (why) => ended(mine, why),
                });
                emu = mine; game = g;
                lib.setLast(g);
                mine.start(g.id, { resume: !fresh && settings.get('resume') !== false, vars: vars() });
                show('play');
                if (!ui.isVisible('GAME')) await ui.open('GAME');
            } catch (e) {
                err = 'The game did not start: ' + (e.message || e);
                log.error('ps1: play', e);
            } finally { starting = false; sync(); menu(); }
        }

        /* ---------- main menu ---------- */
        // a row's text and whether it shows go to the HMI only when they change (and all of them again
        // each time the menu comes on screen)
        const sent = new Map();
        const put = (name, text) => { if (sent.get('t' + name) !== text) { sent.set('t' + name, text); ui.text(name, text); } };
        const shownRow = (name, on) => { if (sent.get('v' + name) !== on) { sent.set('v' + name, on); ui.visible(name, on); } };
        ui.onVisible((name, on) => { if (name === 'MAIN' && on) { sent.clear(); lib.refresh(); menu(); } });
        /** why there are no games, when it is the loader's doing: [a title, lines...]; null when it answers */
        const noLoader = () => (lib.loader === 'missing' ? ['This needs the PS1 game loader', 'Install "PS1 game loader" in the MGU Store, from the source this app came from,', 'and restart the head unit once. It keeps the games and runs the emulator.']
            : lib.loader === 'refused' ? ['Restart the head unit once', 'The PS1 game loader was installed before this app and does not know it yet.', 'Settings in the MGU Store: Restart head unit.']
                : lib.loader === 'failed' ? ['The PS1 game loader does not answer', String(lib.error || '')]
                    : lib.loader === 'asking' ? ['Asking the PS1 game loader for the games...']
                        : !lib.core ? ['This PS1 game loader has no emulator in it', 'Update "PS1 game loader" in the MGU Store.']
                            : /^failed/.test(lib.check || '') ? ['The emulator does not run on this head unit', lib.check.replace(/^failed: /, '')] : null);
        function menu() {
            const cur = game || lib.last(), none = noLoader();
            let info;
            if (err) info = err;
            else if (driving()) info = 'Parked only - the game waits while you drive (Settings: Parked only)';
            else if (none) info = none[0] + (none.length > 1 ? ': ' + none.slice(1).join(' ') : '');
            else info = lib.games.length + (lib.games.length === 1 ? ' game' : ' games') + (lib.free >= 0 ? ', room for ' + mb(lib.free) + ' more' : '') + '. In a game, BACK returns here; the game is kept';
            put('BTN_PLAY', cur ? 'Continue: ' + cur.title : 'Continue');
            shownRow('BTN_PLAY', !!cur);
            put('BTN_GAMES', 'Games (' + lib.games.length + ')');
            put('MENU_INFO', info);
        }
        /** what the game's screen shows from now on: the game ('play'), or a page of the tabs */
        function show(v) {
            if (v === view) return;
            // (games sent from a phone are in the list once the page is left, and their covers asked for anew)
            if (view === 'add') { phone.close(); covers.reset(); }
            view = v;
            pageKey = null;
            if (v !== 'play') { lib.refresh(); if (tabs.name !== v) tabs.open(v); }
            sync();
        }
        /** a page of the tabs, from the menu */
        const page = (v) => { show(v); tabs.open(v); return ui.isVisible('GAME') ? null : ui.open('GAME'); };
        /** the game the emulator already holds goes back on screen as it is; any other is put in */
        const pick = (g) => {
            if (driving()) { menu(); return null; }
            if (!(g && game && emu && game.id === g.id)) return play(g);
            show('play');
            return ui.isVisible('GAME') ? null : ui.open('GAME');
        };
        ui.onClick('BTN_PLAY', () => pick(game || lib.last()));
        ui.onClick('BTN_GAMES', () => page('games'));
        ui.onClick('BTN_ADD', () => page('add'));
        // (the HMI's own screen of them: the drawn one is the tab "Settings")
        ui.onClick('BTN_SET', () => ui.open('SETTINGS'));
        // (games sent or a stick put in while the app runs show up; the texts follow the car standing or driving)
        setInterval(() => { if ((ui.isVisible('MAIN') || (ui.isVisible('GAME') && view !== 'play')) && !starting) { lib.refresh(); menu(); } }, LIST_MS);

        /* ---------- controls ---------- */
        // (while the tabs show, the same controller and touch buttons steer those: nav)
        const ctl = new Controls({
            log, press: () => settings.get('press'), turnR: () => settings.get('turnR'), turnL: () => settings.get('turnL'),
            nav: (ev) => { if (view !== 'play') tabs.input(ev); },
        });
        // the controller events the HMI didn't get while the game holds the controller (the renderer
        // hands them on from mgu-inputgate.so in the HMI)
        let ccuT = 0;
        if (ctx.controller && ctx.controller.onInput) ctx.controller.onInput((v) => { ccuT = Date.now(); ctl.raw(v, true); });
        ctx.signals.watch('de.bmw.infotainment.controlelements.FrontCCU', '1', {
            // (while the game holds the controller, the same events come from the renderer too: that
            // copy wins, this one is for when it doesn't come)
            statusRotaryEncoderState: (v) => { if (Date.now() - ccuT > 1000) ctl.raw(v, false); },
        }, log).then((s) => log.info('controller ' + (s.error ? 'error: ' + s.error : 'subscribed')));
        // (beside a game only the buttons that are drawn there count: under a wide picture the head unit's hidden
        // ones are still where they were, and a finger on the picture is not a button)
        let barShown = null;             // the touch buttons drawn beside the game: a Set of their names; null: all four
        BAR.forEach((b) => ui.onClick(b, () => { if (settings.get('touch') !== false && (view !== 'play' || !barShown || barShown.has(b))) ctl.bar(b); }));
        // A USB gamepad (setting "USB gamepad"): the PS1 game loader reads it while the game's screen shows (pad.js).
        // On the tabs its D-pad moves as the controller's pushes do (held, it moves on), A chooses, LB and RB go to
        // the tab to the left and right. In a game everything on it is the game's: both sticks pressed in together, or the Xbox
        // button (a PlayStation 5 pad's PS button), leave it for the list of games.
        let padWas = 0, again = null;            // the pad's buttons before; a direction held: { ev, bit, at: when it moves on }
        const padSteer = (b) => {
            const down = b & ~padWas;
            padWas = b;
            if (view === 'play') {
                if (wantsOut(b) && !wantsOut(b & ~down)) show('games');
                return;
            }
            if (down & XPAD.L) tabs.input({ tab: -1 });
            if (down & XPAD.R) tabs.input({ tab: 1 });
            [[XPAD.UP, 'N'], [XPAD.DOWN, 'S'], [XPAD.LEFT, 'W'], [XPAD.RIGHT, 'E']].forEach((d) => {
                if (!(down & d[0])) return;
                tabs.input({ push: d[1] });
                again = { ev: { push: d[1] }, bit: d[0], at: Date.now() + HELD_MS };
            });
            if (again && !(b & again.bit)) again = null;
            if (down & (XPAD.A | XPAD.START)) tabs.input({ press: true });
        };
        /** the pad as it is now, to the emulator (which hears of it only when it is another than before) */
        const sendPad = () => { if (emu && going) emu.pad(digital() ? 1 : 2, ctl.peek(), pad.lx, pad.ly, pad.rx, pad.ry); };
        const pad = new Pad({ socket, log, digital, onChange: () => { ctl.setExternal(pad.mask); sendPad(); }, onButtons: padSteer });
        // The game's sound (setting "Sound", on at first), while it runs: the PS1 game loader plays it (sound.js),
        // and once its player is up the head unit's audio manager is asked for the speakers (caraudio.js; not
        // before: they would be taken from the radio for nothing). On a PC there is no audio manager to ask.
        const sound = new Sound({ socket, log });
        const speakers = ctx.signals.hasNative && ctx.signals.hasNative() ? createCarAudio(ctx.signals, log, path.join(ctx.dataDir, 'speakers.json')) : null;
        const loud = () => going && settings.get('sound') !== false;
        /** the sound's state in a few words, for the panel beside the game; null with the setting off */
        const soundSays = () => {
            if (settings.get('sound') === false) return null;
            const s = sound.state, at = speakers ? speakers.state() : null;
            if (s.step === 'missing') return 'Needs the PS1 game loader';
            if (s.step === 'failed') return s.error || 'Not here';
            if (s.step !== 'on') return 'Starting...';
            if (s.player === 'busy') return 'Another app has the sound device';
            if (s.player === 'error') return s.error || 'Cannot be played';
            if (at && at.error) return 'No speakers: ' + at.error;
            return s.player === 'playing' ? 'On the car\'s speakers' : 'Waiting for the speakers';
        };

        /* ---------- run while the game screen is up; hold and save when it is not ---------- */
        const shown = () => ui.isVisible('GAME') && (!ui.hasFocus || ui.hasFocus('GAME'));
        let held = null;
        function sync() {
            const up = shown(), ready = !!emu && emu.step === 'ready';
            const go = view === 'play' && ready && up && !driving();
            if (go !== going) {
                going = go;
                ctl.enable(go);
                if (go) { keptT = Date.now(); stat.since = mono(); ctl.setExternal(pad.mask); sendPad(); emu.run(true); }
                // (held, the emulator makes no pictures and no sound; where the game stands goes to the disk)
                else { if (ready) { emu.run(false); emu.save(); } report(); menu(); }
                // driving off with the game on screen: the list of games, which says why it waits
                if (!go && view === 'play' && up && driving()) { log.info('car moving: game paused'); show('games'); }
            }
            // the controller to this screen alone while it shows, the game or the tabs (the HMI's pull-down /
            // back on a push stay away); BACK and MENU still work. Needs mgu-inputgate.so in the HMI
            if (up !== held) { held = up; if (ctx.controller) ctx.controller.grab(up); }
            ctl.navigate(up && view !== 'play');
            if (going) {
                emu.vars(vars());
                if (Date.now() - keptT > KEEP_MS) { keptT = Date.now(); emu.save(); }
            }
            // a game nobody looks at is put away after a while: the emulator's memory is the head unit's again
            if (emu && !going && !starting) {
                if (!idleT) idleT = Date.now();
                else if (Date.now() - idleT > IDLE_MS) {
                    const old = emu;
                    log.info('ps1: ' + (game ? game.title : 'the game') + ' is put away (held for ' + Math.round(IDLE_MS / 60000) + ' minutes)');
                    emu = null; game = null; frames = 0; figures = null;
                    if (view === 'play') show('games');
                    old.stop(true).then(() => lib.refresh());
                    menu();
                }
            } else idleT = 0;
            // a gamepad is read while the screen shows: it steers the tabs too
            if (up && settings.get('pad') !== false) pad.start(); else { pad.stop(); padWas = 0; again = null; }
            if (loud()) sound.start((emu.info && emu.info.rate) || 44100); else sound.stop();
            // (sound nobody plays is not sent for)
            if (emu && emu.step === 'ready') emu.sound(loud() && sound.ready);
            if (speakers) speakers.want(loud() && sound.state.step === 'on' && ['open', 'playing', 'waiting'].indexOf(sound.state.player) >= 0);
        }
        setInterval(sync, 200);
        if (ui.onFocus) ui.onFocus(() => sync());
        ui.onVisible(() => sync());

        /* ---------- how fast it runs ---------- */
        const stat = { n: 0, run: 0, want: 60, made: 0, lost: 0, busy: 0, late: 0, slips: 0, since: 0, shown: 0, calls: 0, callMs: 0, nosound: 0, sound0: 0 };
        /** a second of the emulator's own figures (core/ps1_core.c) */
        function tally(t) {
            figures = t;
            if (!t.run) return;
            stat.n++; stat.run += Number(t.fps) || 0; stat.made += Number(t.shown) || 0; stat.lost += t.lost | 0; stat.busy += t.busy | 0;
            stat.late += t.late | 0; stat.slips += t.slips | 0; stat.want = Number(t.want) || 60; stat.nosound = t.nosound | 0;
            if (mono() - stat.since > LOG_MS) report();
        }
        function report() {
            if (stat.n) {
                log.info('ps1: ' + stat.n + ' s of ' + (game ? game.title : 'a game') + ': ' + (stat.run / stat.n).toFixed(1) + ' of ' + stat.want.toFixed(0) + ' frames a second, ' +
                    Math.round(stat.busy / stat.n) + '% of a processor core, late ' + stat.late + ', fell behind ' + stat.slips + '; pictures ' + Math.round(stat.made) + ', not taken ' + stat.lost +
                    ', shown ' + stat.shown + ', a call ' + (stat.calls ? (stat.callMs / stat.calls).toFixed(2) : '-') + ' ms; picture ' + pic.w + 'x' + pic.h + '; sound lost ' + (stat.nosound - stat.sound0));
            }
            stat.sound0 = stat.nosound;
            stat.n = stat.run = stat.made = stat.lost = stat.busy = stat.late = stat.slips = stat.shown = stat.calls = stat.callMs = 0;
            stat.since = mono();
        }

        /* ---------- drawing ---------- */
        const fit = (r, s, size, font, max) => {
            if (r.textWidth(s, size, { font, literal: true }) <= max) return s;
            while (s.length > 1 && r.textWidth(s + '...', size, { font, literal: true }) > max) s = s.slice(0, -1);
            return s.trim() + '...';
        };
        /** the panel left of the picture: the game's name, what steers it, the touch buttons */
        function panel(r, right, btns) {
            const x = HMI7.btn.x, w = right - x - 40, f = figures;
            r.text(fit(r, game.title, 46, 'bold', w), x, 92, 46, C.text, { font: 'bold', literal: true });
            const rows = (pad.name ? (pad.sony ? [['Gamepad', 'PS5 pad: its buttons are the game\'s'], ['Leave', 'The PS button, or BACK']]
                : [['Gamepad', 'A Cross, B Circle, X Square, Y Triangle'], ['Leave', 'Both sticks pressed in, or BACK']])
                : [['Gamepad', settings.get('pad') === false ? 'Switched off (Settings)' : 'None: an Xbox or PS5 pad on a cable'], ['Push', 'D-pad'], ['Press', NAMES[settings.get('press')] || 'Cross'],
                    ['Turn right', NAMES[settings.get('turnR')] || null], ['Turn left', NAMES[settings.get('turnL')] || null], ['BACK', 'Menu (the game is kept)']])
                .concat([['Disc', emu && emu.info && emu.info.discs > 1 ? (emu.info.disc + 1) + ' of ' + emu.info.discs + ' (changed on the tab "Games")' : null], ['Sound', soundSays()],
                    ['Speed', f && f.run ? Number(f.fps).toFixed(0) + ' of ' + Number(f.want).toFixed(0) + ' a second, ' + (f.busy | 0) + '% of a core' + (f.lost ? ', ' + f.lost + ' not shown' : '') : 'measuring...']]).filter((q) => q[1]);
            rows.forEach((q, i) => {
                const y = 172 + i * 50;
                r.text(q[0], x, y, 30, C.key, { font: 'bold' });
                r.text(fit(r, String(q[1]), 30, null, w - 230), x + 230, y, 30, C.dim, { literal: true });
            });
            const top = HMI7.barTop + 10, bh = r.h - top - 10;
            btns.forEach((b) => {
                const bx = b.x + 6, bw = Math.min(b.x + b.w, right) - b.x - 12, lit = ctl.lit(b.id), name = String(b.label).toUpperCase();
                // (a button the picture covers part of is drawn as wide as is left of it, if its name still fits)
                if (bw < 60 || bw < r.textWidth(name, 40, { font: 'bold' }) + 36) return;
                barShown.add(b.id);
                r.roundRect(bx, top, bw, bh, 16, lit > 0 ? C.lit : C.btn);
                r.strokeRoundRect(bx, top, bw, bh, 16, 2, C.edge);
                r.text(String(b.label).toUpperCase(), bx + bw / 2, top + bh / 2 + 15, 40, C.text, { align: 'center', font: 'bold' });
            });
        }
        let sr = null;
        function render() {
            if (view !== 'play') return tabsFrame();
            const t0 = mono();
            // (the controller's taps count the screen's frames; the gamepad itself is told as it changes: sendPad)
            if (going) { ctl.mask(); sendPad(); }
            let drew = false;
            if (pic.fresh && pic.px) { pic.fresh = false; setImage(IMG, pic.w, pic.h, pic.px); frames++; drew = true; }
            const stop = !emu || !game ? (err ? 'The game stopped: BACK for the menu' : 'No game: BACK for the menu') : emu.step !== 'ready' ? 'Loading ' + game.title + '...' : !frames ? 'Starting...' : null;
            const cv = ctx.canvas(W, H);
            const pl = cv.place;
            // The console's picture is 240 lines high (480 in some menus) and 256 to 640 pixels wide, and whatever
            // its size it is drawn as high as the screen; how wide is the setting "Picture width" (picture.js).
            const mode = settings.get('width');
            if (pl && pl.full) {
                // screen pixels: the whole display is ours, but for the HMI's back arrow column
                cv.clear([0, 0, 0, 0]);
                if (!sr || sr.w !== pl.w || sr.h !== pl.h) sr = new Recorder(pl.w, pl.h);
                sr.reset();
                const id7 = pl.w === HMI7.screen.w && pl.h === HMI7.screen.h;
                const left = id7 ? HMI7.left : 0, colEnd = id7 ? HMI7.colEnd : 0;
                sr.fillRect(left, 0, pl.w - left, pl.h, C.bg);
                if (left) sr.fillRect(0, colEnd, left, pl.h - colEnd, C.bg);
                if (stop) sr.text(stop, pl.w / 2, pl.h / 2 + 10, 30, C.text, { align: 'center', font: 'bold', literal: true });
                else {
                    const at = picture.size(pic, { w: pl.w - left, h: pl.h }, mode), py = Math.round((pl.h - at.h) / 2);
                    // touch buttons: where the HMI's own (hidden) bar buttons are, so the picture goes to the right,
                    // with a panel beside it while it leaves room for one; a picture too wide for that is in the middle
                    const btns = id7 && settings.get('touch') !== false ? ctx.display.buttons() : [];
                    const where = picture.across(at.w, pl.w, left, HMI7.btn.x, btns.length > 0);
                    barShown = new Set();
                    sr.image(IMG, where.x, py, at.w, at.h);
                    if (where.side) panel(sr, where.x, btns);
                }
                cv.xf(1, 0, 0).append(sr).xf();
            } else {
                // software / standard layout: the game in the app's image area
                cv.clear(C.bg);
                if (stop) cv.text(stop, W / 2, H / 2, 28, C.text, { align: 'center', font: 'bold', literal: true });
                else {
                    const at = picture.size(pic, { w: W, h: H }, mode);
                    barShown = null;
                    cv.image(IMG, Math.round((W - at.w) / 2), Math.round((H - at.h) / 2), at.w, at.h);
                }
            }
            const handed = ui.image('GAME_GFX', cv);
            // what the whole call took, this app's part of a frame: the picture on its way to the renderer
            if (going) { stat.calls++; stat.callMs += mono() - t0; if (drew) stat.shown++; }
            return handed;
        }
        ctx.loop('GAME', 60, render);

        /* ---------- the tabs: the games, games from a phone, the settings ---------- */
        // On the game's screen, in the game's place (the top of this file says why). The page for a phone is
        // open while its tab shows and the car stands; BACK, which hides GAME, closes it.
        // (setting "Add games over the Wi-Fi the car is on", on at first: the page on a Wi-Fi the head unit has joined too)
        const joinedWifi = () => settings.get('joinedWifi') !== false;
        // (what a phone sent is in the list at once: the loader is asked again whenever the page tells something)
        const phone = new Phone({ socket, log, joined: joinedWifi, onChange: () => { pageKey = null; lib.refresh(); } });
        /** the disc in the emulator, or the one on its way in: { disc, discs }; null for a game of one disc, or not in it */
        const discOf = (g) => (game && emu && emu.info && g && g.id === game.id && emu.info.discs > 1 ? { disc: emu.wantDisc != null ? emu.wantDisc : emu.info.disc, discs: emu.info.discs } : null);
        // the games' covers (setting "Game covers", on at first): the loader has them, and is asked for each as its card
        // comes on screen (covers.js, library.js)
        const covers = new Covers({ setImage, log, onChange: () => { pageKey = null; }, read: (what, max) => lib.picture(what, max) });
        // what a card says of its game, and its buttons: the third, for a game of several discs while it is in the
        // emulator, puts the next disc in, as a hand would do it (cards.js)
        const card = cards({ resume: () => settings.get('resume') !== false, live: (g) => !!game && !!emu && game.id === g.id, disc: discOf });
        const tabs = new Tabs({
            name: 'PS1', accent: ACCENT,
            games: () => lib.games, current: () => game || lib.last(), settings,
            about: card.about, actions: card.actions,
            onAct: (g, id) => {
                if (id === 'disc') { const d = discOf(g); if (d) { emu.disc((d.disc + 1) % d.discs); pageKey = null; } return null; }
                return id === 'fresh' ? play(g, true) : pick(g);
            },
            cover: (g) => (settings.get('covers') !== false ? covers.id(g) : 0), frame: () => covers.frame(),
            // (main.js knows why there are none: no loader, or none sent yet)
            empty: () => { const none = noLoader(); return none ? { title: none[0], lines: none.slice(1) } : ['Send them from a phone: the tab "Add games".', 'Or put them in a folder "ps1" on a USB stick.']; },
            // (a PlayStation 5 pad's buttons by their own names, an Xbox pad's by its)
            words: () => ({ ok: pad.sony ? 'Cross' : 'A', tabs: pad.sony ? 'L1 and R1' : 'LB and RB', noPad: 'BACK: the menu. Games want a USB gamepad' }),
            addHints: ['A game\'s cover is found by its name, or picked on the phone', 'USB stick: a .png named like its game is its cover'],
            onTab: (name) => show(name),
            drawAdd: (r, x, y, k, w, h) => addpage.draw(r, x, y, k, w, h, { wait: driving(), state: phone.state, joined: joinedWifi(), words: {
                loader: 'PS1 game loader', size: mb,
                steps: ['Scan the code and pick a game: a .zip, .chd or .pbp, or a .cue with its .bin files', 'Keep the phone\'s page open until it says the game is in the car: a disc takes minutes'],
                idle: [lib.free >= 0 ? 'Room for ' + mb(lib.free) + ' more. A console BIOS file (512 KB) is sent the same way; most games run without.' : 'A console BIOS file (512 KB) is sent the same way; most games run without.'],
                missing: ['It keeps the games and runs the emulator.'],
            } }),
        });
        ui.onVisible((name, on) => {
            if (name !== 'GAME') return;
            pageKey = null;
            if (!on) { phone.close(); if (view === 'add') covers.reset(); lib.refresh(); menu(); }
        });
        settings.onChange(() => { pageKey = null; pad.again(); sendPad(); });
        /** a frame of the game's screen while it shows the tabs (render) */
        function tabsFrame() {
            const now = Date.now();
            // a direction held on the gamepad moves on
            if (again && now >= again.at && (padWas & again.bit)) { tabs.input(again.ev); again.at = now + AGAIN_MS; }
            // the page for a phone is open while its tab is on screen and the car stands
            const wait = driving();
            if (view === 'add' && !wait) phone.open(); else phone.close();
            const cv = ctx.canvas(W, H), pl = cv.place, full = !!(pl && pl.full);
            const id7 = full && pl.w === HMI7.screen.w && pl.h === HMI7.screen.h;
            const btns = id7 && settings.get('touch') !== false ? ctx.display.buttons() : [];
            const notice = err || (wait ? 'Parked only: the games wait while the car moves' : null);
            const cur = game || lib.last();
            const key = [tabs.rev, view, notice, libRev, covers.rev, cur ? cur.id : '', btns.map((b) => (ctl.lit(b.id) > 0 ? 1 : 0)).join(''), pad.name,
                full, pl ? pl.w + 'x' + pl.h + '@' + pl.scale : 'no renderer'].join('|');
            const fresh = key !== pageKey;
            if (fresh) {
                // drawn anew only when what it shows changed (tabs.rev; phone.js, covers.js and the settings say so too), or where it goes
                pageKey = key;
                const info = { notice, bad: !!err, status: lib.loader === 'ok' ? lib.games.length + (lib.games.length === 1 ? ' game' : ' games') + (lib.free >= 0 ? ' \u00b7 room for ' + mb(lib.free) : '') : null,
                    pad: settings.get('pad') !== false ? pad.name || null : undefined };
                if (full) {
                    // screen pixels, as the game's picture: the whole display but for the HMI's back arrow column.
                    // One of the page's pixels is one of the screen's: a cover is drawn at the size it is kept at.
                    addRec = new Recorder(pl.w, pl.h);
                    const left = id7 ? HMI7.left : 0, colEnd = id7 ? HMI7.colEnd : 0;
                    addRec.fillRect(left, 0, pl.w - left, pl.h, C.bg);
                    if (left) addRec.fillRect(0, colEnd, left, pl.h - colEnd, C.bg);
                    // the page ends over the touch buttons, where there are any; else over what steers it, in words
                    const top = HMI7.barTop + 10, bar = BAR.map((id) => btns.find((b) => b.id === id)).filter(Boolean);
                    tabs.draw(addRec, left, 0, 1, pl.w - left, bar.length ? HMI7.barTop - 8 : pl.h - 112, info);
                    const end = bar.length ? bar[bar.length - 1].x + bar[bar.length - 1].w : left + 4;
                    tabs.drawBar(addRec, bar.map((b) => ({ x: b.x + 6, y: top, w: b.w - 12, h: pl.h - top - 10, lit: ctl.lit(b.id) > 0 })),
                        pl.w - end >= 560 ? { x: end + 36, y: bar.length ? top : pl.h - 112, w: pl.w - end - 76 } : null);
                } else {
                    // the app's own image area: the page as much smaller as that takes
                    const k = Math.min(1, H / PAGE_H);
                    addRec = new Recorder(W, H, { textScale: pl ? pl.scale : 1 });
                    tabs.draw(addRec, 0, 0, k, W / k, H / k, info);
                }
            }
            // without the renderer the HMI keeps the picture it has; the renderer wants a frame every second at least
            if (!pl && !fresh) return null;
            if (full) cv.clear([0, 0, 0, 0]).xf(1, 0, 0).append(addRec).xf(); else cv.clear(C.bg).append(addRec);
            return ui.image('GAME_GFX', cv);
        }
        lib.refresh();
        menu();
        log.info('ps1 app started: ' + ctx.spec.version + ', the PS1 game loader at ' + socket);
    },
});
