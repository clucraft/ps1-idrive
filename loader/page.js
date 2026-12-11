'use strict';
/**
 * page.js - the page a phone opens to send PlayStation games to the car.
 *
 * The service starts this as its own process, as the user "nobody" and not as root: what the page can do is
 * write into the loader's library (games.js has its folders). It serves, under an address only the QR code on the
 * car's screen tells (http://<car Wi-Fi address>:<port>/<token>/):
 *
 *   GET    /<token>/                          the page
 *   GET    /<token>/games                     the games the page has saved, the BIOS files, the room left
 *   POST   /<token>/games?name=F&game=G       a file of the game G (the file as the request's body). A .zip is
 *                                             kept until it has all arrived, unpacked into the game, and deleted.
 *                                             A 512 KB .bin is a PlayStation BIOS and goes to the BIOS folder.
 *   DELETE /<token>/games?name=G              takes a game out again, and its cover (its memory card stays)
 *   GET    /<token>/covers?name=G             a game's cover, a PNG (the page shows it beside the game)
 *   POST   /<token>/covers?name=G             a game's cover (a PNG as the request's body: covers.js says which are
 *                                             taken); with &found=0 and no body: the phone looked for one and found none
 *   DELETE /<token>/covers?name=G             takes a game's cover out again
 *
 * The covers are the phone's work: it looks a game's box art up by its name in a collection on the internet (the
 * libretro thumbnails, on GitHub), over its own connection, or takes a picture picked on the phone, makes it as
 * small as the app shows it and sends that. The car fetches nothing.
 *
 * Games are big: a file is written to the disk as it arrives, never held in memory, and nothing is begun that
 * would leave the disk with less than games.RESERVE free.
 *
 * It talks to the service over the channel fork() gives a child:
 *   from it   { op: 'listen', addresses: [...] }     the car Wi-Fi's addresses to serve on, whenever they change
 *   to it     { event: 'listening', addresses }, { event: 'receiving', name, got, size } (once a second, while a file
 *             arrives or a zip is unpacked), { event: 'saved', name, size, files, replaced }, { event: 'removed', name },
 *             { event: 'refused', name, why }, { event: 'cover', name, found } (a game's cover came, or none was found),
 *             { event: 'strangers' } (many requests without the token),
 *             { event: 'folder', error } (at its start: it cannot write the library)
 *
 *   node page.js '{"token": "...", "port": 8495, "dir": "<the library>"}'
 *
 * Part of the PS1 game loader (ps1-idrive, MIT). Runs on the head unit's Node 8.
 */
const fs = require('fs');
const http = require('http');
const path = require('path');
const crypto = require('crypto');
const querystring = require('querystring');
const games = require('./games');
const covers = require('./covers');
const unzip = require('./unzip');
const core = require('./core');

const STRANGERS = 100;              // requests without the token before the page is closed
const HEAD = 40960;                 // this much of a file is looked at before it is believed
const UPLOAD_IDLE_MS = 15 * 60000;  // a connection that sends a game may be silent this long (a zip being unpacked)
// what the page says of this app, and where its games' box art is looked up
const WORDS = { APP: 'PlayStation', NAME: 'PS1', ACCENT: '#2a5bd7', ART: 'Sony_-_PlayStation', SIDE: String(covers.SIDE), DISCS: '1' };
const ART_HOST = 'https://raw.githubusercontent.com';

const HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>%APP% games for the car</title>
<style>
  body { font: 17px/1.4 -apple-system, system-ui, sans-serif; margin: 0; padding: 20px; background: #111418; color: #e8eaed; }
  h1 { font-size: 24px; margin: 0 0 6px; color: #fff; }
  h2 { font-size: 16px; margin: 26px 0 4px; color: #aab1ba; }
  p { margin: 6px 0 16px; color: #aab1ba; }
  .pick { display: block; background: %ACCENT%; color: #fff; text-align: center; padding: 15px; border-radius: 12px; font-weight: 600; }
  input[type=file] { display: none; }
  .auto { display: flex; align-items: center; gap: 14px; margin: 16px 0 0; border: 1px solid #2a3038; border-radius: 12px; padding: 12px 14px; }
  .auto span { flex: 1; } .auto b { display: block; color: #fff; font-size: 16px; } .auto small { color: #aab1ba; font-size: 13px; line-height: 1.35; display: block; }
  .auto input { width: 26px; height: 26px; accent-color: %ACCENT%; }
  ul { list-style: none; margin: 12px 0 0; padding: 0; }
  li { padding: 10px 0; border-bottom: 1px solid #2a3038; word-break: break-word; }
  #room { margin-top: 14px; }
  li.ok { color: #7ddc8a; } li.bad { color: #ff8f8f; }
  .top { display: flex; align-items: center; gap: 14px; }
  .art { width: 64px; height: 64px; flex: none; background: #1a1e24; object-fit: contain; display: flex; align-items: center; justify-content: center; color: #8c939c; font-size: 26px; font-weight: 700; }
  .what { flex: 1; min-width: 0; } .what b { display: block; color: #fff; font-size: 16px; } .what small { color: #aab1ba; font-size: 14px; }
  .acts { display: flex; gap: 10px; margin-top: 10px; }
  .acts button, .acts label { font: inherit; font-size: 15px; font-weight: 600; flex: 1; min-height: 44px; box-sizing: border-box; display: flex; align-items: center; justify-content: center; text-align: center; background: none; color: #e8eaed; border: 1px solid #4a525c; border-radius: 10px; padding: 4px 10px; }
  .acts button.del { flex: none; color: #ff8f8f; border-color: #7a3a44; padding: 4px 16px; }
  #note { font-size: 13px; color: #8c939c; margin-top: 18px; }
</style>
</head>
<body>
<h1>%APP% games for the car</h1>
<p>Pick a game's files on this phone: one .zip, .chd or .pbp, or a .cue together with all its .bin files. A zip is unpacked in the car. A game is big: keep this page open until it says the game is in the car.</p>
<label class="pick">Choose a game's files<input id="files" type="file" multiple></label>
<label class="auto"><span><b>Find covers by name</b><small>Box art is looked up on this phone's connection and sent after the game. The car needs no internet.</small></span><input id="auto" type="checkbox" checked></label>
<ul id="sent"></ul>
<h2 id="count">In the car</h2>
<ul id="games"></ul>
<p id="room"></p>
<p id="note">This page works while "Add games" is open on the car's screen. A USB stick with a folder "ps1" works too, without this page.</p>
<script>
(function () {
  var base = location.pathname.replace(/\/+$/, '') + '/';
  var ART = '%ARTHOST%/libretro-thumbnails/%ART%/master/Named_Boxarts/', SIDE = %SIDE%, DISCS = %DISCS%;
  var byId = function (id) { return document.getElementById(id); };
  var sent = byId('sent'), list = byId('games'), note = byId('note'), auto = byId('auto'), count = byId('count'), room = byId('room');
  var said = {};                      // what was last said of a game's cover, by the game's name
  try { auto.checked = localStorage.getItem('covers') !== 'off'; } catch (e) { /* not kept */ }
  auto.onchange = function () { try { localStorage.setItem('covers', auto.checked ? 'on' : 'off'); } catch (e) { /* not kept */ } };
  function size(n) { return n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : n < 1073741824 ? (n / 1048576).toFixed(1) + ' MB' : (n / 1073741824).toFixed(2) + ' GB'; }
  function make(tag, text, cls) { var e = document.createElement(tag); if (text != null) e.textContent = text; if (cls) e.className = cls; return e; }
  function item(parent, text, cls) { var li = make('li', text, cls); parent.appendChild(li); return li; }
  function answer(x) { try { return JSON.parse(x.responseText) || {}; } catch (e) { return {}; } }
  function gone() { note.textContent = 'The page is closed. Open "Add games" in the %NAME% app again and scan the new code.'; }
  // done(the request, or null when nothing answered); sending(part done, 0 to 1) while the body goes out
  function ask(method, url, body, done, type, sending) {
    var x = new XMLHttpRequest();
    x.open(method, url);
    if (type) x.responseType = type;
    if (sending) x.upload.onprogress = function (e) { if (e.lengthComputable) sending(e.loaded / e.total); };
    x.onload = function () { done(x); };
    x.onerror = function () { done(null); };
    x.send(body || null);
  }

  /* ---------- covers ---------- */
  // the names a game's box art may have in the collection: its own, and its title with one of the usual regions
  // (a game that comes on discs is named as it is, without a file's ending, and is there under its first disc's name)
  function artNames(file) {
    var name = DISCS ? file : file.replace(/\.[A-Za-z0-9]+$/, ''), safe = function (s) { return s.replace(/[&*\/:\x60<>?\\|"]/g, '_'); };
    var bare = name.replace(/\s*[(\[][^)\]]*[)\]]/g, '').replace(/\s+/g, ' ').trim(), out = [];
    var add = function (n) { n = safe(n); if (n && out.indexOf(n) < 0) out.push(n); };
    var regions = ['(USA)', '(World)', '(Europe)', '(Japan)', '(USA, Europe)'];
    add(name);
    if (DISCS && !/\(Disc \d+\)/i.test(name)) add(name + ' (Disc 1)');
    if (bare) regions.forEach(function (r) { add(bare + ' ' + r); });
    if (bare && DISCS) regions.slice(0, 3).forEach(function (r) { add(bare + ' ' + r + ' (Disc 1)'); });
    return out;
  }
  // done(the picture, or null; true when the collection could not be reached at all)
  function findArt(file, done) {
    var names = artNames(file), i = 0;
    (function next() {
      if (i >= names.length) return done(null, false);
      ask('GET', ART + encodeURIComponent(names[i++]) + '.png', null, function (x) {
        if (!x) return done(null, true);
        if (x.status === 200 && x.response && x.response.size) return done(x.response, false);
        next();
      }, 'blob');
    })();
  }
  // a picture as a cover: as big as fits SIDE each way, its colours a little coarser (it packs smaller), a PNG
  function toCover(blob, done) {
    var url = URL.createObjectURL(blob), img = new Image();
    img.onerror = function () { URL.revokeObjectURL(url); done(null); };
    img.onload = function () {
      var w = img.naturalWidth, h = img.naturalHeight, src = img;
      URL.revokeObjectURL(url);
      if (!w || !h) return done(null);
      var k = Math.min(1, SIDE / w, SIDE / h), cw = Math.max(1, Math.round(w * k)), ch = Math.max(1, Math.round(h * k));
      // by halves first: made much smaller in one step a picture comes out rough
      while (w / 2 >= cw * 1.5 && h / 2 >= ch * 1.5) {
        var half = document.createElement('canvas');
        half.width = w = Math.round(w / 2); half.height = h = Math.round(h / 2);
        half.getContext('2d').drawImage(src, 0, 0, w, h);
        src = half;
      }
      var c = document.createElement('canvas'), g = c.getContext('2d');
      c.width = cw; c.height = ch;
      g.imageSmoothingEnabled = true; g.imageSmoothingQuality = 'high';
      g.drawImage(src, 0, 0, cw, ch);
      try {
        var d = g.getImageData(0, 0, cw, ch), p = d.data;
        for (var i = 0; i < p.length; i += 4) { p[i] = (p[i] & 248) | (p[i] >> 5); p[i + 1] = (p[i + 1] & 248) | (p[i + 1] >> 5); p[i + 2] = (p[i + 2] & 248) | (p[i + 2] >> 5); }
        g.putImageData(d, 0, 0);
      } catch (e) { /* as it is */ }
      if (!c.toBlob) return done(null);
      c.toBlob(function (b) { done(b); }, 'image/png');
    };
    img.src = url;
  }
  // a picture for a game, to the car: done(true), or done(false, why)
  function sendCover(game, picture, done) {
    toCover(picture, function (png) {
      if (!png) return done(false, 'not a picture this phone can read');
      ask('POST', base + 'covers?name=' + encodeURIComponent(game), png, function (x) {
        if (!x) { gone(); return done(false, 'the car did not answer'); }
        var a = answer(x);
        done(!!a.ok, a.error || 'not taken');
      });
    });
  }
  // a game's cover looked up by its name and sent; what came of it is said beside the game
  function lookUp(game, done) {
    said[game] = 'looking for its cover...';
    findArt(game, function (picture, offline) {
      if (!picture) {
        said[game] = offline ? 'no cover: this phone has no way to the internet now' : 'no cover found by its name';
        if (!offline) ask('POST', base + 'covers?name=' + encodeURIComponent(game) + '&found=0', null, function () {});
        return done();
      }
      sendCover(game, picture, function (ok, why) { said[game] = ok ? 'cover found by its name' : 'cover: ' + why; done(); });
    });
  }
  // one after the other, as long as the switch is on; each(n) before the n-th
  function lookUpAll(names, i, done, each) {
    if (i >= names.length || !auto.checked) return done();
    if (each) each(i);
    lookUp(names[i], function () { refresh(); lookUpAll(names, i + 1, done, each); });
  }

  /* ---------- the games in the car ---------- */
  function row(g) {
    var li = make('li'), top = make('div', null, 'top'), what = make('div', null, 'what'), acts = make('div', null, 'acts'), art;
    if (g.cover) { art = make('img', null, 'art'); art.alt = ''; art.src = base + 'covers?name=' + encodeURIComponent(g.name) + '&at=' + Date.now(); }
    else art = make('div', g.name.charAt(0).toUpperCase(), 'art');
    what.appendChild(make('b', g.name));
    what.appendChild(make('small', size(g.size) + ' · ' + (said[g.name] || (g.cover ? 'has a cover' : 'no cover yet'))));
    top.appendChild(art); top.appendChild(what);
    if (!g.cover) {
      var find = make('button', 'Find cover');
      find.onclick = function () { find.disabled = true; find.textContent = 'Looking...'; lookUp(g.name, refresh); };
      acts.appendChild(find);
    }
    var pick = make('label', g.cover ? 'Change cover' : 'Pick a picture'), file = make('input');
    file.type = 'file'; file.accept = 'image/*';
    file.onchange = function () {
      var f = file.files && file.files[0];
      if (!f) return;
      said[g.name] = 'sending your picture...';
      sendCover(g.name, f, function (ok, why) { said[g.name] = ok ? 'your own picture' : 'cover: ' + why; refresh(); });
    };
    pick.appendChild(file);
    acts.appendChild(pick);
    if (g.cover) {
      var none = make('button', 'No cover');
      none.onclick = function () { ask('DELETE', base + 'covers?name=' + encodeURIComponent(g.name), null, function (x) { if (!x) return gone(); said[g.name] = 'no cover'; refresh(); }); };
      acts.appendChild(none);
    }
    var del = make('button', 'Remove', 'del');
    del.onclick = function () {
      if (!confirm('Remove ' + g.name + ' from the car? Its memory card stays.')) return;
      ask('DELETE', base + 'games?name=' + encodeURIComponent(g.name), null, function (x) { if (!x) return gone(); delete said[g.name]; refresh(); });
    };
    acts.appendChild(del);
    li.appendChild(top); li.appendChild(acts);
    return li;
  }
  function refresh() {
    ask('GET', base + 'games', null, function (x) {
      if (!x) return gone();
      var a = answer(x), all = a.games || [];
      if (x.status !== 200 && !a.error) return gone();
      list.textContent = '';
      if (a.error) return item(list, a.error, 'bad');
      count.textContent = 'In the car' + (all.length ? ' · ' + all.length + (all.length === 1 ? ' game' : ' games') : '');
      all.forEach(function (g) { list.appendChild(row(g)); });
      if (!all.length) item(list, 'None of your own yet.');
      (a.bios || []).forEach(function (f) { item(list, 'BIOS: ' + f.name); });
      room.textContent = a.free >= 0 ? size(Math.max(0, a.free)) + ' of room left for games.' : '';
    });
  }
  // the files one after the other; then, for each game that came of them, its cover (the switch above)
  function send(files, i, names) {
    if (i >= files.length) {
      refresh();
      if (!names.length || !auto.checked) return;
      var li = item(sent, '');
      return lookUpAll(names, 0, function () { li.parentNode.removeChild(li); }, function (n) { li.textContent = 'Looking for ' + (names.length > 1 ? 'cover ' + (n + 1) + ' of ' + names.length : 'the cover of ' + names[0]) + '...'; });
    }
    var f = files[i].file, li = item(sent, f.name + ' ...');
    ask('POST', base + 'games?name=' + encodeURIComponent(f.name) + '&game=' + encodeURIComponent(files[i].game), f, function (x) {
      if (!x) { li.className = 'bad'; li.textContent = f.name + ': the car did not answer'; return gone(); }
      var a = answer(x);
      li.className = a.ok ? 'ok' : 'bad';
      li.textContent = a.ok ? (a.bios ? f.name + ' is the car\'s PlayStation BIOS now' : f.name + ' is in the car, in ' + a.name + (a.files > 1 ? ' (' + a.files + ' files)' : '')) : f.name + ': ' + (a.error || 'not taken');
      if (a.ok && !a.bios && a.name && names.indexOf(a.name) < 0) names.push(a.name);
      send(files, i + 1, names);
    }, null, function (part) { li.textContent = f.name + ' ... ' + (part >= 1 ? 'the car is putting it away' : Math.round(100 * part) + ' % of ' + size(f.size)); });
  }
  byId('files').onchange = function () {
    var picked = Array.prototype.slice.call(this.files || []);
    this.value = '';
    // files picked together with one sheet (.cue and the like) are one game, named after the sheet; the sheet goes first
    var sheet = /\.(cue|m3u|ccd|mds|toc)$/i, sheets = picked.filter(function (f) { return sheet.test(f.name); });
    var game = sheets.length === 1 ? sheets[0].name.replace(/\.[^.]+$/, '') : null;
    picked.sort(function (a, b) { return (sheet.test(b.name) ? 1 : 0) - (sheet.test(a.name) ? 1 : 0); });
    send(picked.map(function (f) { return { file: f, game: game || f.name.replace(/\.[^.]+$/, '') }; }), 0, []);
  };
  refresh();
})();
</script>
</body>
</html>
`.replace(/%ARTHOST%/g, ART_HOST).replace(/%([A-Z]+)%/g, (m, k) => (WORDS[k] != null ? WORDS[k] : m));

const CLOSED = '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>PS1</title></head>' +
    '<body style="font: 17px sans-serif; padding: 20px">Nothing here. Open "Add games" in the PS1 app on the car\'s screen and scan the code it shows.</body></html>\n';

// (the page may ask the car, and the one place its games' box art is looked up; a picture it shows is the car's, or one the phone holds)
const HEADERS = {
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self' " + ART_HOST + "; img-src 'self' blob:; base-uri 'none'; form-action 'none'",
};

/** opts: { token, port, dir: the library, tell(message), free(dir): bytes free or -1 } -> { handle(req, res), listen(addresses), close() } */
function createPage(opts) {
    const tell = opts.tell || (() => {});
    const token = Buffer.from(String(opts.token));
    const lib = opts.dir, freeOf = opts.free || core.free;
    const servers = new Map();          // address -> http.Server
    let strangers = 0, serial = 0;
    const first1 = (v) => (Array.isArray(v) ? v[0] : v);

    const send = (res, code, type, body) => {
        if (res.headersSent) return;
        const data = Buffer.from(body);
        res.writeHead(code, Object.assign({ 'Content-Type': type, 'Content-Length': data.length }, HEADERS));
        res.end(data);
    };
    const json = (res, code, o) => send(res, code, 'application/json; charset=utf-8', JSON.stringify(o) + '\n');

    /** what follows /<token> in the path, or null without the token */
    function inside(pathname) {
        const given = Buffer.from(pathname.slice(1, 1 + token.length));
        if (pathname[0] !== '/' || given.length !== token.length || !crypto.timingSafeEqual(given, token)) return null;
        const rest = pathname.slice(1 + token.length);
        return rest === '' || rest[0] === '/' ? rest : null;
    }

    /** the room there is for `bytes` more: null, or why not */
    function noRoom(bytes) {
        const free = freeOf(lib);
        if (free < 0) return null;                               // cannot be told here: the disk says so itself when it is full
        return free - games.RESERVE >= bytes ? null : 'no room in the car: ' + Math.max(0, Math.floor((free - games.RESERVE) / 1048576)) + ' MB left for games';
    }

    let lastTold = 0;
    const receiving = (name, got, size, force) => {
        const now = Date.now();
        if (!force && now - lastTold < 1000) return;
        lastTold = now;
        tell({ event: 'receiving', name, got, size });
    };

    /** the file `tmp` becomes the file `name` of the folder `dir`; one file a name, whatever its letters' case */
    function settle(tmp, dir, name) {
        let replaced = false;
        games.filesIn(dir).filter((f) => f.name.toLowerCase() === name.toLowerCase()).forEach((f) => { replaced = true; try { fs.unlinkSync(path.join(dir, f.name)); } catch (e) { /* gone */ } });
        fs.renameSync(tmp, path.join(dir, name));
        return replaced;
    }

    /** a zip that has arrived: its files into the game's folder. A Promise of { name, size, files, bios }. */
    function unpack(zipFile, gameName, label) {
        let list = unzip.entries(zipFile).filter((e) => !e.dir);
        const named = list.map((e) => ({ e, name: games.safeFile(e.name) })).filter((x) => x.name);
        if (!named.length) return Promise.reject(games.refused('no PlayStation game in the zip'));
        if (named.length > games.IN_GAME) return Promise.reject(games.refused('more than ' + games.IN_GAME + ' files in the zip'));
        const sheet = named.some((x) => /\.(cue|ccd|mds|toc)$/i.test(x.name));
        const bios = named.filter((x) => !sheet && games.isBios(x.name, x.e.size));
        const mine = named.filter((x) => bios.indexOf(x) < 0);
        const size = named.reduce((n, x) => n + x.e.size, 0);
        const why = noRoom(size);
        if (why) return Promise.reject(games.refused(why));
        const l = games.prepare(lib);
        const dir = path.join(l.games, gameName);
        if (mine.length) games.mkdirs(dir);
        let done = 0, replaced = false;
        const made = [];                                 // what this zip has put in place so far: taken out again if the rest fails
        const one = (x) => {
            const into = bios.indexOf(x) >= 0 ? l.bios : dir, tmp = path.join(into, '.' + (++serial) + '.' + process.pid + '.part');
            return unzip.extract(zipFile, x.e, tmp, (n) => receiving(label, done + n, size)).then((n) => {
                // (what is in a zip is looked at as what the phone sends is: the first bytes say what it is)
                const fd = fs.openSync(tmp, 'r'), head = Buffer.alloc(Math.min(HEAD, n));
                fs.readSync(fd, head, 0, head.length, 0);
                fs.closeSync(fd);
                const no = into === l.bios ? null : games.refuse(x.name, head, sheet);
                if (no) { fs.unlinkSync(tmp); throw games.refused(x.name + ': ' + no); }
                // (a BIOS under a name in small letters, as one that is sent by itself)
                const as = into === l.bios ? x.name.toLowerCase() : x.name;
                if (settle(tmp, into, as)) replaced = true;
                made.push(path.join(into, as));
                done += n;
            });
        };
        return named.reduce((p, x) => p.then(() => one(x)), Promise.resolve()).then(() => ({ name: gameName, size, files: mine.length, replaced, bios: bios.length > 0 && !mine.length }))
            .catch((e) => { made.forEach((f) => { try { fs.unlinkSync(f); } catch (e2) { /* gone */ } }); games.sweep(lib); throw e; });
    }

    function receive(req, res, rawName, rawGame) {
        const zip = games.IS_ZIP.test(String(rawName || '')), label = games.shown(rawName);
        const name = zip ? null : games.safeFile(rawName), gameName = games.safeGame(rawGame || rawName);
        const total = Number(req.headers['content-length']);
        const no = (code, why) => { tell({ event: 'refused', name: label, why }); json(res, code, { ok: false, error: why }); };
        if (!zip && !name) return no(400, 'not a file of a PlayStation game (.zip, .chd, .pbp, .cue with its .bin files, .iso, .img)');
        if (!gameName) return no(400, 'a name with no letters in it');
        if (!(total > 0)) return no(411, 'the phone did not say how big the file is');
        if (total > games.MAX_FILE) return no(413, 'bigger than ' + Math.floor(games.MAX_FILE / 1073741824) + ' GB');
        const room = noRoom(zip ? total * 2 : total);            // (a zip lies beside what comes out of it for a while)
        if (room) return no(507, room);
        let l;
        try {
            l = games.prepare(lib);
            if (games.carGames(lib).length >= games.MAX_GAMES) return no(507, 'there are ' + games.MAX_GAMES + ' games already');
        } catch (e) { return no(500, 'the car cannot use its games folder (' + (e.code || 'error') + ')'); }
        const bios = !zip && games.isBios(name, total);
        const dir = zip ? l.root : bios ? l.bios : path.join(l.games, gameName);
        const tmp = path.join(dir, '.' + (++serial) + '.' + process.pid + '.part');
        let out = null, got = 0, over = false, heads = [], headLen = 0, checked = zip || bios;
        const drop = () => { try { fs.unlinkSync(tmp); } catch (e) { /* never made */ } if (!zip && !bios) { try { if (!fs.readdirSync(dir).length) fs.rmdirSync(dir); } catch (e) { /* in use */ } } };
        const fail = (code, why) => {
            if (over) return;
            over = true;
            // (the half file goes once it is closed - on some systems it cannot be deleted before - and the phone is answered then)
            let told = false;
            const end = () => { if (told) return; told = true; drop(); no(code, why); };
            if (out) { out.once('close', end); out.destroy(); setTimeout(end, 2000); } else end();
            // what is still on its way is read and thrown away when it is little, so the phone gets to read the answer
            if (total - got > 16 * 1024 * 1024) setTimeout(() => req.destroy(), 300); else req.resume();
        };
        try {
            if (!zip && !bios) games.mkdirs(dir);
            out = fs.createWriteStream(tmp, { flags: 'wx', mode: 0o644 });
        } catch (e) { return no(500, 'the car could not save it (' + (e.code || 'error') + ')'); }
        if (req.socket) req.socket.setTimeout(UPLOAD_IDLE_MS);
        const check = () => {
            if (checked) return true;
            checked = true;
            const sheet = games.filesIn(dir).some((f) => /\.(cue|ccd|mds|toc)$/i.test(f.name));
            const why = games.refuse(name, Buffer.concat(heads, headLen), sheet);
            heads = [];
            if (why) { fail(400, why); return false; }
            return true;
        };
        out.on('error', (e) => fail(e.code === 'ENOSPC' ? 507 : 500, e.code === 'ENOSPC' ? 'the car\'s disk is full' : 'the car could not save it (' + (e.code || 'error') + ')'));
        req.on('data', (d) => {
            if (over) return;
            got += d.length;
            if (got > total) return fail(400, 'more arrived than was announced');
            if (!checked) { heads.push(d); headLen += d.length; if (headLen >= HEAD && !check()) return; }
            if (!out.write(d)) { req.pause(); out.once('drain', () => req.resume()); }
            receiving(label, got, total);
        });
        req.on('error', () => fail(400, 'the phone stopped sending'));
        req.on('aborted', () => fail(400, 'the phone stopped sending'));
        req.on('end', () => {
            if (over) return;
            if (got !== total) return fail(400, 'the phone stopped sending');
            if (!check()) return;
            over = true;
            out.end(() => {
                try { const fd = fs.openSync(tmp, 'r+'); fs.fsyncSync(fd); fs.closeSync(fd); } catch (e) { /* the rename below says so */ }
                if (!zip) {
                    try {
                        const replaced = settle(tmp, dir, bios ? name.toLowerCase() : name);
                        const g = bios ? { name, size: total, files: 1, replaced, bios: true } : { name: gameName, size: total, files: games.filesIn(dir).length, replaced, bios: false };
                        tell(Object.assign({ event: 'saved' }, g));
                        return json(res, 200, Object.assign({ ok: true }, g));
                    } catch (e) { drop(); return no(500, 'the car could not save it (' + (e.code || 'error') + ')'); }
                }
                receiving(label, 0, total, true);
                let p;
                try { p = unpack(tmp, gameName, label); } catch (e) { p = Promise.reject(e); }
                p.then((g) => {
                    try { fs.unlinkSync(tmp); } catch (e) { /* gone */ }
                    tell(Object.assign({ event: 'saved' }, g));
                    json(res, 200, Object.assign({ ok: true }, g));
                }).catch((e) => {
                    try { fs.unlinkSync(tmp); } catch (e2) { /* gone */ }
                    const said = e && (e.refused || e.zip);
                    if (!said) console.error('ps1 loader page: unpacking ' + label + ': ' + (e && e.message));
                    no(said ? 400 : 500, said ? e.message : e && e.code === 'ENOSPC' ? 'the car\'s disk is full' : 'the zip could not be unpacked');
                });
            });
        });
    }

    /** a game's cover: shown, taken, told to be none, or taken out again */
    function cover(req, res, rawGame, query) {
        const game = games.clean(rawGame, 80);
        if (!game) return json(res, 400, { ok: false, error: 'not a game\'s name' });
        if (req.method === 'GET') {
            const b = covers.read(lib, game);
            if (!b) return send(res, 404, 'text/plain; charset=utf-8', 'no cover\n');
            res.writeHead(200, Object.assign({ 'Content-Type': 'image/png', 'Content-Length': b.length }, HEADERS));
            return res.end(b);
        }
        if (req.method === 'POST' && first1(query.found) === '0') { tell({ event: 'cover', name: game, found: false }); return json(res, 200, { ok: true }); }
        if (req.method === 'POST') {
            const max = covers.MAX_COVER, big = () => json(res, 413, { ok: false, error: 'bigger than ' + (max >> 10) + ' KB' });
            if (Number(req.headers['content-length']) > max) return big();
            const parts = [];
            let size = 0, over = false;
            req.on('data', (d) => {
                if (over) return;
                size += d.length;
                if (size > max) { over = true; parts.length = 0; big(); req.destroy(); return; }
                parts.push(d);
            });
            req.on('error', () => { over = true; });
            req.on('end', () => {
                if (over) return;
                try {
                    const saved = covers.save(lib, game, Buffer.concat(parts, size));
                    tell({ event: 'cover', name: saved.name, found: true });
                    json(res, 200, Object.assign({ ok: true }, saved));
                } catch (e) {
                    if (!e.refused) console.error('ps1 loader page: saving the cover of ' + game + ': ' + e.message);
                    json(res, e.refused ? 400 : 500, { ok: false, error: e.refused ? e.message : 'the car could not save it (' + (e.code || 'error') + ')' });
                }
            });
            return null;
        }
        if (req.method === 'DELETE') { const removed = covers.remove(lib, game); return json(res, removed ? 200 : 404, { ok: removed }); }
        res.writeHead(405, Object.assign({ Allow: 'GET, POST, DELETE', 'Content-Length': 0 }, HEADERS));
        return res.end();
    }

    function handle(req, res) {
        const url = String(req.url || ''), q = url.indexOf('?');
        const rest = inside(q < 0 ? url : url.slice(0, q));
        if (rest === null) {
            if (++strangers === STRANGERS) tell({ event: 'strangers' });
            return send(res, 404, 'text/html; charset=utf-8', CLOSED);
        }
        const query = q < 0 ? {} : querystring.parse(url.slice(q + 1));
        const first = (v) => (Array.isArray(v) ? v[0] : v);
        if (rest === '' && req.method === 'GET') { res.writeHead(302, Object.assign({ Location: '/' + opts.token + '/', 'Content-Length': 0 }, HEADERS)); return res.end(); }
        if (rest === '/' && req.method === 'GET') return send(res, 200, 'text/html; charset=utf-8', HTML);
        if (rest === '/covers') return cover(req, res, first(query.name), query);
        if (rest !== '/games') return send(res, 404, 'text/html; charset=utf-8', CLOSED);
        if (req.method === 'GET') {
            try { return json(res, 200, { games: covers.mark(games.carGames(lib), lib), bios: games.biosList(lib), free: Math.max(-1, freeOf(lib) - games.RESERVE) }); }
            catch (e) { return json(res, 500, { ok: false, error: 'The car cannot read its games folder (' + (e.code || 'error') + ')' }); }
        }
        if (req.method === 'POST') return receive(req, res, first(query.name), first(query.game));
        if (req.method === 'DELETE') {
            let removed = false;
            try { removed = games.removeGame(lib, first(query.name)); } catch (e) { return json(res, 500, { ok: false, error: 'the car could not remove it (' + (e.code || 'error') + ')' }); }
            if (removed) { covers.remove(lib, first(query.name)); tell({ event: 'removed', name: games.clean(first(query.name), 80) }); }
            return json(res, removed ? 200 : 404, { ok: removed });
        }
        res.writeHead(405, Object.assign({ Allow: 'GET, POST, DELETE', 'Content-Length': 0 }, HEADERS));
        res.end();
    }

    /** serves on these addresses, and on no others any more */
    function listen(addresses) {
        const want = (addresses || []).filter((a, i, all) => typeof a === 'string' && all.indexOf(a) === i);
        Array.from(servers.keys()).filter((a) => want.indexOf(a) < 0).forEach((a) => { servers.get(a).close(); servers.delete(a); });
        want.filter((a) => !servers.has(a)).forEach((a) => {
            const server = http.createServer(handle);
            server.maxConnections = 16;
            server.setTimeout(60000);
            server.on('error', (e) => {
                if (servers.get(a) === server) servers.delete(a);
                console.error('ps1 loader page: ' + a + ':' + opts.port + ': ' + e.message);
                tell({ event: 'listening', addresses: Array.from(servers.keys()).filter((x) => servers.get(x).listening), error: a + ': ' + (e.code || e.message) });
            });
            server.listen(opts.port, a, () => tell({ event: 'listening', addresses: Array.from(servers.keys()).filter((x) => servers.get(x).listening) }));
            servers.set(a, server);
        });
    }

    function close() { servers.forEach((s) => s.close()); servers.clear(); }

    covers.sweep(lib);
    try { games.sweep(lib); fs.readdirSync(lib).filter((f) => /\.part$/.test(f)).forEach((f) => fs.unlinkSync(path.join(lib, f))); } catch (e) { /* no library yet */ }
    return { handle, listen, close };
}

if (require.main === module) {
    let config = null;
    try { config = JSON.parse(process.argv[2]); } catch (e) { /* below */ }
    if (!config || !/^[0-9a-f]{16,64}$/.test(config.token || '') || !(config.port > 0) || typeof config.dir !== 'string') {
        console.error('ps1 loader page: started without its token, port and folder');
        process.exit(2);
    }
    const tell = (m) => { if (process.connected) process.send(m); };
    const page = createPage({ token: config.token, port: config.port, dir: config.dir, tell });
    try { games.prepare(config.dir); fs.accessSync(path.join(config.dir, 'games'), fs.constants.W_OK | fs.constants.X_OK); }
    catch (e) { console.error('ps1 loader page: the library ' + config.dir + ': ' + (e.code || e.message)); tell({ event: 'folder', error: e.code || e.message }); }
    process.on('message', (m) => { if (m && m.op === 'listen') page.listen(m.addresses); });
    // the service is gone: so is the page
    process.on('disconnect', () => { page.close(); process.exit(0); });
    process.on('SIGTERM', () => { page.close(); process.exit(0); });
}

module.exports = { createPage, HTML, WORDS, ART_HOST };
