'use strict';
/**
 * addpage.js - the page "Add games" of the game's screen (tabs.js): what to scan with a phone, or why there is
 * nothing to scan, and what came in.
 *
 *   draw(r, x0, y0, k, wl, hl, { wait, state, joined, words })
 *
 * r: a kit Recorder; the page is laid out wl wide and hl high and drawn k times as big with its top left corner
 * at x0, y0 (under the tabs). wait: the car moves and the app is for parked cars; state: phone.js's
 * { step, page, error }; joined: the page is asked for on a Wi-Fi the head unit has joined (the app's setting);
 * words: what differs between the apps this file is in (the NES, the SNES and the PS1 app):
 *   { files: '.nes files', loader: 'NES game loader', folder: 'nes', store: 'the source this app came from',
 *     steps: [the second and third thing to do, in place of "Scan the code..." and "Covers come along..."],
 *     idle: [lines while nothing came in yet], missing: [lines under "This needs the loader", in place of the USB stick's],
 *     size(bytes): a size in words, for a game on its way }
 *
 * A game that takes minutes to arrive says how far it is (page.receiving: { name, got, size }; the PS1 loader tells it).
 *
 * What came in is the loader's list (loader/service.js: saved), the last three: a game added, replaced or
 * removed, one that was not taken and why, and whether its cover came with it (cover: true) or none was found
 * for its name (cover: false).
 */
const { qr } = require('./qr');

const PAD = 40;
const C = { text: '#e8eaed', soft: '#aab1ba', dim: '#8c939c', key: '#ffffff', bad: '#ff8f8f', good: '#7ddc8a', paper: '#ffffff', ink: '#000000' };

/** a QR code as dark runs on white paper, as big as fits a square of `side` at x, y (screen pixels) */
function code(r, text, x, y, side) {
    const q = qr(text), k = Math.max(1, Math.floor(side / (q.size + 8))), at = Math.round((side - q.size * k) / 2);
    r.fillRect(x, y, side, side, C.paper);
    for (let row = 0; row < q.size; row++) {
        for (let col = 0; col < q.size; col++) {
            if (!q.modules[row * q.size + col]) continue;
            let end = col;
            while (end + 1 < q.size && q.modules[row * q.size + end + 1]) end++;
            r.fillRect(x + at + col * k, y + at + row * k, (end - col + 1) * k, k, C.ink);
            col = end;
        }
    }
}

/** what a line of the loader's list says, and whether it is bad news: [name, words, bad] */
function told(g) {
    if (g.refused) return [g.name, 'Not taken: ' + g.refused, true];
    if (g.removed) return [g.name, 'Removed', false];
    if (g.bios) return [g.name, 'A console BIOS, added', false];
    if (g.coverOnly) return [g.name, g.cover ? 'Its cover is here' : 'No cover found by its name: pick a picture on the phone', false];
    const how = g.replaced ? 'Replaced' : 'Added';
    return [g.name, g.cover === true ? how + ', with its cover' : g.cover === false ? how + '. No cover found by its name: pick a picture on the phone' : how, false];
}

function draw(r, x0, y0, k, wl, hl, o) {
    const s = o.state || {}, page = s.page || {}, w = o.words || {};
    const X = (x) => Math.round(x0 + x * k), Y = (y) => Math.round(y0 + y * k), S = (v) => Math.max(1, Math.round(v * k));
    const text = (t, x, y, size, colour, opts) => r.text(t, X(x), Y(y), size * k, colour, opts) / k;
    const fits = (t, size, max, opts) => {
        let q = String(t);
        if (r.textWidth(q, size * k, opts) <= max * k) return q;
        while (q.length > 1 && r.textWidth(q + '...', size * k, opts) > max * k) q = q.slice(0, -1);
        return q.trim() + '...';
    };
    const say = (title, lines, colour) => {
        text(title, PAD, 96, 44, C.text, { font: 'bold' });
        lines.forEach((t, i) => text(fits(t, 28, wl - 2 * PAD, { literal: true }), PAD, 156 + i * 42, 28, colour || C.soft, { literal: true }));
    };
    if (o.wait) return say('Parked only', ['The code to scan shows when the car stands.', 'Settings: Parked only.']);
    if (s.step === 'open' && page.url) {
        // which Wi-Fi the code is for: one the head unit has joined, or its own (the loader says: nets)
        const nets = page.nets || [], joined = !!nets[0] && nets[0].kind === 'joined';
        const side = Math.max(160, Math.min(444, hl - 44)), x = PAD + 20 + side + 52, room = wl - x - PAD;
        code(r, page.url, X(PAD + 20), Y(24), S(side));
        text('Scan with your phone', x, 66, 44, C.key, { font: 'bold' });
        [joined ? 'The phone on the same Wi-Fi as the car (your home Wi-Fi, or the phone\'s own hotspot)' : 'The phone on the car\'s Wi-Fi (wireless CarPlay, or its hotspot)',
        ].concat(w.steps || ['Scan the code with the camera and pick your games: ' + (w.files || 'the files'),
            'Covers come along: found by each game\'s name, or a picture you pick on the phone']).slice(0, 3).forEach((t, i) => {
            text(String(i + 1), x, 120 + i * 40, 28, C.key, { font: 'bold', literal: true });
            text(fits(t, 28, room - 34, { literal: true }), x + 34, 120 + i * 40, 28, C.soft, { literal: true });
        });
        text(fits(page.url, 24, room, { literal: true }), x, 246, 24, C.dim, { literal: true });
        // a game on its way: how far it is
        const got = page.receiving, recent = (page.saved || []).slice(got ? -2 : -3), size = w.size || ((n) => Math.max(1, Math.round(n / 1048576)) + ' MB');
        let top = 276;
        if (got) {
            const part = got.size > 0 ? Math.max(0, Math.min(1, got.got / got.size)) : 0, wide = Math.min(room, 880);
            text(fits('Receiving ' + got.name + ': ' + size(got.got) + ' of ' + size(got.size), 26, room, { literal: true }), x, top + 26, 26, C.key, { literal: true });
            r.roundRect(X(x), Y(top + 42), S(wide), S(10), S(5), '#1a1e24');
            if (part > 0) r.roundRect(X(x), Y(top + 42), Math.max(2, S(wide * part)), S(10), S(5), C.good);
            top += 74;
        }
        recent.forEach((g, i) => {
            const y = top + i * 74, q = told(g), c = q[2] ? C.bad : C.good;
            // a tick, or a cross
            r.circle(X(x + 14), Y(y + 30), S(14), q[2] ? '#4a2026' : '#1d4a2a');
            if (q[2]) { r.line(X(x + 8), Y(y + 24), X(x + 20), Y(y + 36), S(3), c); r.line(X(x + 20), Y(y + 24), X(x + 8), Y(y + 36), S(3), c); }
            else { r.line(X(x + 7), Y(y + 31), X(x + 12), Y(y + 36), S(3), c); r.line(X(x + 12), Y(y + 36), X(x + 21), Y(y + 24), S(3), c); }
            text(fits(q[0], 26, room - 46, { font: 'bold', literal: true }), x + 46, y + 26, 26, C.key, { font: 'bold', literal: true });
            text(fits(q[1], 22, room - 46, { literal: true }), x + 46, y + 56, 22, q[2] ? C.bad : g.removed || g.cover === false ? C.soft : C.good, { literal: true });
        });
        if (got || recent.length) return null;
        if (/^failed/.test(page.firewall || '')) {
            ['The head unit\'s firewall could not be opened:', fits(page.firewall, 24, room, { literal: true })].forEach((t, i) => text(t, x, 300 + i * 36, 24, C.bad, { literal: true }));
        } else if (joined && nets.some((n) => n.kind === 'car')) {
            // the car's own Wi-Fi is up as well: a phone on wireless CarPlay is on that one, and this code is not for it
            ['A phone on wireless CarPlay is on the car\'s own Wi-Fi instead. For that, switch off', '"Add games over the Wi-Fi the car is on" in the tab "Settings".'].forEach((t, i) => text(fits(t, 24, room, { literal: true }), x, 300 + i * 36, 24, C.dim, { literal: true }));
        } else (w.idle || []).forEach((t, i) => text(fits(t, 24, room, { literal: true }), x, 300 + i * 36, 24, C.dim, { literal: true }));
        return null;
    }
    if (s.step === 'open' && o.joined) return say('No Wi-Fi to send over', ['Connect the car to the Wi-Fi your phone is on: your home Wi-Fi, or the phone\'s own hotspot.', 'Or connect the phone for wireless CarPlay. The code to scan shows here then.']);
    if (s.step === 'open') return say('The car\'s Wi-Fi is off', ['Switch on the car\'s hotspot, or connect the phone for wireless CarPlay.', 'The code to scan shows here then.']);
    if (s.step === 'missing') {
        return say('This needs the ' + (w.loader || 'game loader'), ['Install "' + (w.loader || 'game loader') + '" in the MGU Store, from ' + (w.store || 'the source this app came from') + ',', 'and restart the head unit once.']
            .concat(w.missing || ['', 'Without it: put your ' + (w.files || 'games') + ' in a folder "' + (w.folder || 'games') + '" on a USB stick.']));
    }
    if (s.step === 'refused') return say('Restart the head unit once', ['The ' + (w.loader || 'game loader') + ' was installed before this app and does not know it yet.', 'Settings in the MGU Store: Restart head unit.']);
    if (s.step === 'failed') return say('The page did not open', [String(s.error || '')], C.bad);
    return say('Opening the page...', []);
}

module.exports = { draw, code, told };
