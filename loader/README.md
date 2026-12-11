# PS1 game loader

A service for the head unit that does for the [PS1 app](../README.md) what an app cannot do itself. Without it the app has no games and no PlayStation: install both.

- It **keeps the games**: a PlayStation game is a disc of hundreds of megabytes, and an app's own folder is small and is emptied when the app crashes. The loader has a folder of its own, and reads games from a USB stick where they are.
- It **runs the emulator**, `ps1-core`: PCSX-ReARMed with the lightrec recompiler, built as one program. The app shows its pictures, sends it the gamepad and passes its sound on.
- It **takes games from a phone**: *Add games* in the app shows a QR code; the phone opens a page and picks the files.
- It **reads a USB gamepad** (an Xbox pad or a PS5 pad on a cable) and **plays the sound**, as the NES and SNES game loaders do.

> **Not on a car yet.** Everything here has run on a PC only (see [What has run where](../README.md#what-has-run-where)). The parts it shares with the NES and SNES game loaders (the page and its firewall rule, the gamepad, the sound, the units) have run on one car in those projects. The emulator has never run on a head unit.

**Beside the NES and SNES game loaders.** Everything of this loader has its own name, so all three can be installed at once: the socket `/run/clucraft-ps1-loader.sock`, the units `clucraft-ps1-loader.socket` and `.service`, the folder `/var/opt/clucraft-ps1-loader`, the port 8495 (theirs are 8493 and 8494), the firewall rules' comment `clucraft-ps1-loader`, the programs `ps1-core`, `ps1-usbpipe` and `ps1-sound`.

## Using it

1. In the MGU Store, from the source `clucraft/ps1-idrive`: install **PS1** first, then **PS1 game loader**.
2. **Restart the head unit once** (the Store's Settings → Restart head unit). The loader's socket is made at a start, and the head unit only then knows the loader's programs as ones that may stop without the unit restarting.
3. In the PS1 app, **Add games**: with the phone on the same Wi-Fi as the car, scan the code and pick a game's files. That is the Wi-Fi the car has joined (your home Wi-Fi, the phone's own hotspot), or the car's own (wireless CarPlay, the car's hotspot).
4. A game is big: keep the phone's page open until it says the game is in the car. The car's screen shows how far it is.
5. **Its cover** (since 0.2.0): once the game is in the car the page looks its box art up by its name and sends it after. A game it finds none for has *Pick a picture*, which takes any picture on the phone, and *Find cover* to look again; the switch *Find covers by name* at the top turns the lookup off. See [A game's cover](#a-games-cover).

Or put the games on a USB stick, in a folder `ps1` (or `psx`, `playstation`): they are played from the stick and never copied.

### What a game is

| you send | it becomes |
|---|---|
| one `.zip` of a game | unpacked on the head unit into one game; the zip is deleted |
| one `.chd` or `.pbp` | one game |
| a `.cue` picked together with all its `.bin` files | one game, named after the `.cue` |
| several discs of one game in one `.zip`, or picked together with a `.m3u` | one game of several discs; without a `.m3u` the loader writes the list, discs in order |
| a `.bin` of exactly 512 KB (`scph1001.bin` and the like) | a PlayStation BIOS, kept for all games |

A file is believed by what it begins with, not by its name. A bare `.bin` or `.iso` is taken when it begins as a disc does; a `.bin` that is a track of music has no mark at all and is taken only together with a sheet that names it. Anything else is refused, and the phone's page and the car's screen say why.

### Where things are

| | |
|---|---|
| `/var/opt/clucraft-ps1-loader/library/games/<Game>/` | a game's files |
| `…/library/saves/<Game>.mcd` | its memory card: the plain 128 KB file every PlayStation emulator reads |
| `…/library/saves/<Game>.state` | where it was left |
| `…/library/bios/` | BIOS files, if you sent one |
| `…/library/covers/<Game>.png` | its cover, as the phone's page sent it |
| `/media/<stick>/ps1/` | a USB stick's games: read, never written |

All of it belongs to the user `nobody`. Taking a game out on the phone's page removes its files, its cover and where it was left; its memory card stays. Nothing is begun that would leave the head unit's disk with less than 512 MB free. Expect removing the loader in the Store to take that folder with it, games and memory cards included (not tried on a car): copy the `saves` folder off first if the memory cards matter.

## What runs, and as whom

| | runs as | does |
|---|---|---|
| `service.js` | root | answers the PS1 app on its socket; puts the page's port into the firewall and takes it out; starts the others |
| `page.js` | `nobody` | listens on the Wi-Fi while *Add games* is up; checks and writes the games, and their covers |
| `pictures.js` | `nobody` | reads a game's cover for the app, when its card comes on screen |
| `ps1-core` | `nobody` | the emulator, one process a game; talks to the app on the app's own connection |
| `ps1-usbpipe` | the PS1 app's user, in the group of the head unit's USB devices | passes a gamepad's USB packets on |
| `ps1-sound` | `nobody`, in the group of the head unit's sound devices | plays a game's sound into the head unit's sound mixer |

- **Started by the app, never at boot.** systemd starts the service when the PS1 app connects to the socket. Two minutes after the app is gone it ends.
- **Only the PS1 app can ask.** The socket belongs to the PS1 app's own group (`sockgroup.js`).
- **The port is open only while the screen is up**: one rule per chain, for the Wi-Fi's interfaces and port 8495, each with the comment `clucraft-ps1-loader`. They go when the app leaves the screen, when 15 minutes pass without a game, and when the service ends however it ends (`cleanup.js`).
- **The address is the key.** The page is at `http://<address>:8495/<20 random characters>/`, new each time. Without those characters every request is "not found"; after 100 such requests the page closes.
- **Nothing that listens on the Wi-Fi, reads a game or runs one is root.** A game is data from the internet as far as the head unit is concerned, and the emulator executes code it makes from that data. So the emulator refuses to run a game as root, and can write only what `nobody` can: the library.
- **A game is named by an id out of the loader's own list**, never by a path from a request. The options the app may set are the emulator's own (`pcsx_rearmed_…`) with plain values, and nothing else is passed on.
- **It cannot restart the head unit by crashing.** No core file reaches the head unit's crash handler (`LimitCORE=1`, and the emulator refuses to dump one), the three programs are named in `crashNames`, and a service that keeps failing is given up on after ten starts in ten minutes.
- **It stays out of the way**: `Nice=10`, at most two of the head unit's four cores (`CPUQuota=200%`), 384 MB of memory.

## A game's cover

The app shows its games as cards with their covers (the PS1 app from 0.2.0). A cover is a PNG named like its game, in `covers/` in the library.

- **The phone does the looking, not the car.** The page asks `raw.githubusercontent.com` for `libretro-thumbnails/Sony_-_PlayStation/master/Named_Boxarts/<the game's name>.png`: under the game's own name, under that with `(Disc 1)` (a game of several discs is there under its first), and under its title with the usual region endings (`(USA)`, `(World)`, `(Europe)`, `(Japan)`, `(USA, Europe)`). That is the [libretro thumbnails](https://github.com/libretro-thumbnails/libretro-thumbnails) collection, named the way game collections name their files. **The head unit makes no request to anyone**; a phone that has no internet while it is on the car's Wi-Fi finds none, and says so. What the phone sends to GitHub is the names of the games it looks up.
- **The phone makes it small:** 256 pixels each way at most, which is the size the app shows it at (the head unit draws a picture without smoothing), and sends it as a PNG, 320 KB at most.
- **What the page takes** (`covers.js`): a PNG by its signature, its header and the layout of its parts; 8 bits a channel, RGB or RGBA, not interlaced, 256 pixels each way at most, 320 KB at most; for a game the page has saved, under that game's name with `.png` (the name its memory card is kept under); 16 MB of covers in all. Written as `nobody`, to a temporary name first, never through a link someone left there. It does not unpack the picture. The app does, when it shows it, and gives up as soon as more comes out than the header's 256 x 256 allows (`app/png.js`), so a picture that lies about its size costs a refusal and no memory.
- **A game on a USB stick may bring its own:** a `.png` with the game's name beside its file, or in the game's folder (named as the folder, or `cover.png`), 2 MB at most. It is read where it is; the app makes it small.
- **How the app gets one:** the library is `nobody`'s and the app is another user, so the app asks the service (`{"cmd":"cover","id":…}`, the id out of the loader's own list), and the service has a helper read the file: `pictures.js`, started as `nobody` like the page and the emulator, and gone a minute after the last picture. It hands over a plain file that begins as a PNG does, never one behind a link, and no more than it is told. The service, which is root, reads no picture itself.
- **The page's own rules** (its Content-Security-Policy) let it reach itself and `raw.githubusercontent.com`, show pictures from itself and from the phone, and nothing else.
- **It goes with its game:** removing a game on the page removes its cover; *No cover* beside a game that has one removes the cover alone, and *Change cover* puts another in its place.

What has run, on a PC (2026-12-11, Linux): the routes, the refusals, the loader's list and the helper in the tests, against the real page over HTTP and the real service over its socket; games and covers sent to this loader beside the app in the kit's emulator, arriving on the app's shelf. The page itself was run in a desktop Chromium acting as a phone, with the collection stood in for: a cover found under a game's first disc's name, none found, one picked by hand, one taken out again, a game removed with its cover. The collection's address and that it answers a page on another site were checked by hand. **No real phone has opened this page with covers, the helper has not run as `nobody` on a head unit, and nothing of the covers has run on a car.**

## The emulator

`ps1-core` is [PCSX-ReARMed](https://github.com/libretro/pcsx_rearmed) (commit `73926073`, unchanged, the submodule `vendor/pcsx_rearmed`) with a small frontend of this project's, [`core/ps1_core.c`](../core/ps1_core.c). [`core/build.js`](../core/build.js) builds it with zig 0.14.1 as one statically linked file for `x86_64-linux-musl`, `-march=silvermont`: it asks the head unit for no library, and for nothing its Atom lacks. Two builds give the same bytes; `node core/build.js --check` says whether the committed file is what the source gives.

```
ps1-core --version                       ps1-core 1 PCSX-ReARMed 73926073 lightrec
ps1-core --check --game Pad_Test.exe     ok ps1-core 1 PCSX-ReARMed 73926073: 120 frames in 94 ms, 119 pictures of 320x240
ps1-core --system DIR --game FILE [--card FILE] [--state FILE] [--resume] [--var key=value]...
```

- **The self-check** runs once, when the app first asks for the games: two seconds of the test program as fast as they go, as `nobody`. Its line goes to the journal (`core: self-check …`) and to the app's log. On a car it answers the first question there is: does the recompiler's code run here, and how fast.
- **Packets, not a library.** The app and the emulator talk over the app's connection to the loader, which the loader hands to the emulator: a byte of type, four of length, the payload. The top of `core/ps1_core.c` lists them. A picture is sent as it is (RGBA, 320 x 240 as a rule); the graphics chip does the stretching in the app's renderer.
- **Held until the app says run**, and held again when the app's screen goes. After three seconds without a word from the app the emulator holds the game and saves where it is, by itself.
- **The memory card** is written a moment after the game wrote to it, to a new file that then takes the old one's place. **Where the game is** (4.4 MB) is written by a thread of its own, so the game does not stutter: when the app leaves the game's screen, every two minutes of play, and when the emulator is asked to end.

## A USB gamepad, and the sound

Both are the NES and SNES game loaders' (their READMEs have the detail): the head unit's kernel has no gamepad driver, so `ps1-usbpipe` passes the packets of an Xbox One or Series pad on a cable through usbfs and `pad.js` knows what they mean; an app has no sound device, so `ps1-sound` plays what the app passes on into the head unit's mixer (`plug:smartx:CarLifeMedia_CF_48_STEREO`), and the app asks the head unit's audio manager for the speakers.

**A PlayStation 5 pad** (DualSense, DualSense Edge; since 0.1.1) is read the same way, through the same `ps1-usbpipe`: on a cable it is a HID device, and the loader reads the one interface of class `03` that Sony's vendor and product numbers (`054c:0ce6`, `054c:0df2`) mark as its buttons. Nothing is sent to it, and its other three interfaces (a headset's, USB audio) are not opened. Its report is told to the app in the Xbox pad's terms, by position, so the app needs to know only what to call the buttons on the screen. No such pad has been plugged in anywhere yet: the layout is the Linux kernel's (`drivers/hid/hid-playstation.c`).

What a PlayStation changes: the app is told **the whole pad**: both sticks and both triggers, not only the buttons, at most every 4 ms; and the sound is the emulator's 44100 samples a second.

## Trying it without a car

`npm run emu` (in the repository's top folder) runs the loader beside the app's emulator: as you, without a firewall, serving on the PC's own addresses. `ps1-core` is a Linux program: on Linux it runs as it is, on Windows through WSL; where neither is to be had, `test/fake-core.js` stands in (a picture that shows the pad, and no PlayStation). `npm test` runs the service against stand-ins for the firewall program, the gamepad's reader and the sound's player, and against the real emulator where the computer can run it.

## Licence

The scripts and `ps1-usbpipe`, `ps1-sound` and Pad Test are under the MIT licence (`LICENSE`). **`ps1-core` is under the GNU General Public License, version 3 or later** (`COPYING.GPL-3`), which is what its parts allow together: PCSX-ReARMed (GPL-2.0-or-later), lightrec (LGPL-2.1-or-later), GNU lightning (LGPL-3.0-or-later), libchdr (BSD-3-Clause) and smaller ones. `NOTICE` lists them, and says where the complete source of the binary is: this repository, with its submodule `vendor/pcsx_rearmed`.

No game and no BIOS comes with it.
