# PS1 for iDrive 7

PlayStation games on the centre display of a BMW with iDrive 7 (the MGU head unit), for cars whose head unit is rooted and runs the [MGU Store](https://github.com/robertnisipeanu/mgu-store). Built on the same foundations as [nes-idrive](https://github.com/clucraft/nes-idrive) and [snes-idrive](https://github.com/clucraft/snes-idrive), and installs beside them.

> **Not on a car yet.** Everything here has run on a PC only, on 2026-12-09: see [What has run where](#what-has-run-where). The parts it shares with the NES and SNES projects have run on one car in those projects. The PlayStation emulator has never run on a head unit, and whether the head unit is fast enough for it is not known.

Two things are installed, and both are needed:

| | what it is | licence |
|---|---|---|
| **PS1** (`clucraft_ps1`) | the app: the menus, the picture, the controls. No emulator is in it. | MIT |
| **PS1 game loader** (`clucraft-ps1-loader`) | a service that keeps the games, runs the emulator ([PCSX-ReARMed](https://github.com/libretro/pcsx_rearmed) with the lightrec recompiler), takes games from a phone, reads the gamepad and plays the sound. [Its own README](loader/README.md) says what runs as whom. | scripts MIT; the emulator GPL-3.0-or-later |

No game and no BIOS comes with it, except Pad Test, a small test program written for this project.

## What it does

### Games

- **From a phone.** *Add games* shows a QR code. With the phone on the same Wi-Fi as the car (the Wi-Fi the car has joined, such as your home network or the phone's hotspot, or the car's own), scan it and pick a game's files on the page that opens. A game is hundreds of megabytes: keep the page open until it says the game is in the car; the car's screen shows how far it is.
- **From a USB stick.** A folder `ps1` (or `psx`, `playstation`) on the stick, the games in it as files or one folder a game. They are played from the stick and never copied.
- **What a game is:** one `.zip` of a game (unpacked on the head unit), a `.chd`, a `.pbp`, or a `.cue` picked together with its `.bin` files. Several discs in one `.zip`, or picked together, are one game; the disc is changed on the *Games* tab.
- **A BIOS is not needed.** The emulator has a stand-in of its own. A real one (a `.bin` of exactly 512 KB, such as `scph1001.bin`, sent like a game) is kept and used from then on, and some games need it.
- Nothing is taken that would leave the head unit's disk with less than 512 MB free.
- **Covers** (since app and loader 0.2.0): see [The games screen](#the-games-screen).

### The games screen

![The games as a shelf of cards with their covers: the one played last in a wide card at the left with Continue, Start over and its disc, more cards to its right, the letters the titles begin with under them, four touch buttons at the bottom](docs/tabs-games.png)

*The games screen as the app draws it for the head unit's 1920 x 720 screen (its own drawing code, played into the kit's software canvas on a PC). The games and covers in these pictures are made up for them.*

Since 0.2.0 the games are **a shelf of cards**, each with its cover. The one played last comes first, then every game by title. It is the screen the NES and SNES apps have too.

- **The card in focus is the wide one at the left:** the cover, the game's name, what is kept of it (a saved game, a memory card), where it is, how many discs and how big, and its buttons, ***Continue*** or ***Play***, ***Start over*** for a game that has a place to carry on from, and, for a game of several discs while it is in the emulator, ***Disc 1 of 2***, which puts the next disc in. The cards after it follow to the right; under them, which card of how many, and the letters the titles begin with.
- **Steering:** turn the controller, or push it right and left, to go along the shelf; press to play; push down for the card's other buttons, up for the tabs. A gamepad's D-pad and Cross (an Xbox pad's A) do the same, L1 and R1 change tabs. A finger has the four buttons under the page: the next tab, a card back, a card on, play. (The page itself takes no touch: the head unit gives a drawn screen none.)
- **A cover is a small PNG named like its game,** and like the games it is the loader's to keep. It gets to the car in two ways:
  - **From the phone, after the game.** The page that sends games looks each one's box art up by its name in the [libretro thumbnails](https://github.com/libretro-thumbnails/libretro-thumbnails) collection on GitHub, **on the phone's own connection: the car fetches nothing and needs no internet.** Collections name their files the way that collection does (`Game Name (USA).chd`, `Game Name (USA) (Disc 1).chd`), so most are found. For one that is not, or when the phone has no internet while it is on the car's Wi-Fi, *Pick a picture* on the page takes any picture on the phone. The switch *Find covers by name* on the page turns the lookup off. The phone makes the picture as small as the card shows it (256 pixels) before it sends it.
  - **On a USB stick,** a `.png` with the game's name beside its file (`Game Name (USA).png`), or in the game's folder (named as the folder, or `cover.png`), up to 2 MB and 1024 pixels each way. The app makes it small each time it first shows it; nothing is written to the stick or the car for it.
- **A game without a cover has a tile of its own,** a pattern and colours made from its name, so the shelf never has a hole. The setting *Game covers* off gives every game its tile.
- Covers live in `covers/` in the loader's library, 16 MB of them at most, and go when their game is removed on the phone's page. The app asks the loader for a game's cover when its card comes on screen.

| | |
|---|---|
| ![Add games: the code to scan, a game on its way, and what came in](docs/tabs-add.png) | ![The settings in two columns, by group](docs/tabs-settings.png) |
| *Add games*: the code to scan, a game on its way, and what came in, with its cover or without. | *Settings*: by group; push left or right, or press, to change one. |

### Controls

**An Xbox One or Xbox Series pad on a cable**, in the car's USB port (the loader reads it; the head unit has no gamepad driver of its own):

| Xbox pad | PlayStation |
|---|---|
| A, B, X, Y | Cross, Circle, Square, Triangle (by position) |
| LB, RB | L1, R1 |
| LT, RT (pulled a third of the way) | L2, R2 |
| D-pad | D-pad |
| both sticks | both sticks (DualShock); pressed in: L3, R3 |
| Menu, View | Start, Select |
| **both sticks pressed in together, or the Xbox button** | back to the list of games (the game is kept) |

**A PlayStation 5 pad (DualSense, DualSense Edge) on a cable** (since app and loader 0.1.1): its buttons, sticks and triggers are the game's own, Create is Select and Options is Start. The PS button, or both sticks pressed in together, goes back to the list of games. The touchpad, the microphone's button, the lights and the rumble do nothing. On Bluetooth it is not read, and neither is a PlayStation 4 pad.

With the setting *The game's pad* on "First pad", the game sees the pad without sticks that the first PlayStations came with, and the left stick is the D-pad: for the few games that do not know a DualShock.

**The iDrive controller** steers the menus, and is enough for a slow game: push is the D-pad, press is Cross, a click right is Circle, a click left is Start (the settings change which). **BACK** returns to the menu; the game is kept and carries on where it was left.

**Touch buttons** beside the picture: Start, Circle, Cross and Select, as many as fit beside the picture's width.

### The picture

As high as the screen (720 lines), and as wide as the setting **Picture width** says:

| setting | the picture on the 1920 x 720 screen |
|---|---|
| As on a TV (4:3) | 960 wide, as the game was made; a panel with the game's name, the controls and the speed beside it |
| Wider (16:10) | 1152 wide; the panel is narrower |
| Wider still (16:9) | 1280 wide, in the middle; no panel |
| The whole screen (stretched) | all of it; no panel, no touch buttons |

The emulator sends each picture as the console made it (320 x 240 as a rule) and the head unit's graphics chip stretches it.

### Sound

On the car's speakers, in place of the radio while a game runs. The setting *Sound on the car's speakers* switches it off, and the radio then plays on.

### Saves

- **A memory card for each game**, kept beside the games: the plain 128 KB file every PlayStation emulator reads (`saves/<Game>.mcd`). It is written a moment after the game writes to it.
- **Where the game was left** is kept too: when you leave the game, every two minutes of play, and when the loader is asked to stop. *Continue* carries on there; *Start over*, on the game's card, does not. (What a head unit leaves a running game time for when the car is switched off is not known: at worst the last two minutes are lost, and never the memory card.)
- They are in the loader's folder, not the app's, so an app that crashes does not lose them.

### Settings

| setting | at first | |
|---|---|---|
| Parked only | on | the game waits while the car moves |
| Carry on where the game was left | on | |
| Picture width | As on a TV (4:3) | see above |
| USB gamepad | on | |
| The game's pad | DualShock | or the first pad, without sticks |
| Controller press / turn right / turn left | Cross / Circle / Start | what the iDrive controller does in a game |
| Touch buttons beside the picture | on | |
| Sound on the car's speakers | on | |
| When the game is too slow | draw fewer pictures, keep the speed | or draw every picture and run slower |
| High-resolution pictures | as they are | or shrunk: less to draw |
| The console's dither pattern | on | |
| 3D drawn twice as fine | off | much slower |
| Second processor core for drawing | as the emulator sees fit | |
| Console BIOS | a real one when there is one | or always the emulator's stand-in |
| Processor emulation | recompiler | the interpreter is very slow: for a game that misbehaves |
| Add games over the Wi-Fi the car is on | on | off: only the car's own Wi-Fi |
| Game covers | on | off: a tile for every game |

## How it works

```
 app (Node 8, the head unit's app sandbox)          PS1 game loader (a systemd service, started by the app)
 ┌──────────────────────────────────────┐  socket  ┌─────────────────────────────────────────────────────────┐
 │ menus, tabs, settings                │ ───────► │ service.js (root): the games' list, the firewall rule   │
 │ picture -> the head unit's renderer  │ ◄─────── │   ├ ps1-core (nobody): the emulator, one process a game │
 │ pad and controller -> the emulator   │  packets │   ├ page.js (nobody): the page a phone sends games to   │
 │ sound -> the loader's player         │          │   ├ ps1-usbpipe: the gamepad's USB packets              │
 └──────────────────────────────────────┘          │   └ ps1-sound: the game's sound into the car's mixer    │
                                                   └─────────────────────────────────────────────────────────┘
```

**Why the emulator is a program and not part of the app**, as it is in the NES and SNES apps (WebAssembly inside the app): a PlayStation is some ten times the work of an SNES, and the head unit's Node 8 has no fast way to run it. As a program of its own the emulator has a recompiler for the console's processor, may use more than one of the head unit's four cores, and does not count against the app's limits. An app may not start programs, so the loader does, as it already starts the gamepad's reader and the sound's player.

The app connects to the loader's socket and asks for a game by an id out of the loader's own list. The loader starts `ps1-core` as the user `nobody` and hands it the connection: from then on the app and the emulator talk directly, in packets (a byte of type, four of length, the payload; listed at the top of [`core/ps1_core.c`](core/ps1_core.c)). The emulator keeps the console's pace by itself, holds the game when the app's screen goes or the app stops talking, and writes the memory card and the game's place without being asked twice.

`ps1-core` is one statically linked file for `x86_64-linux-musl`, built with zig for the head unit's Atom (`-march=silvermont`): it asks the head unit for no library. The first time the app asks for the games, the loader has it check itself (two seconds of Pad Test, as fast as they go), and the app shows what it said if it failed.

## What has run where

**All of this ran on a PC, on 2026-12-09: Windows 11 on a Ryzen 7 9800X3D, the emulator inside WSL2 (Ubuntu 26.04). No head unit has run any of it.**

- **The tests** (`npm test`): 51 checks pass on Node 24 and on Node 8.17 on Windows (the emulator through WSL), and on Node 8.17 on Linux in WSL (the emulator as on a head unit: started by the loader and handed the app's connection). They cover the packets; picture widths; the pad's mapping; the iDrive controller; the tabs; the loader's game checks, zips, and the page a phone uses (over HTTP, with a stand-in for the firewall program); playing through the loader with a stand-in for the emulator; the gamepad and the sound with stand-ins for their programs; and the real emulator.
- **The real emulator** (PCSX-ReARMed 73926073, lightrec): Pad Test through the loader at 60 pictures a second of 320 x 240, with sound, a held button changing the picture, the memory card written, the game's place saved and found again. Its self-check takes about 90 ms for 2 s of Pad Test on this PC: 22 times a PlayStation's speed, on a processor several times the head unit's.
- **A disc**: Pad Test on a disc image the tests make ([`tools/disc.js`](tools/disc.js): a `.cue` and its `.bin`) starts from the disc's own boot file and plays; two such discs as one game, and the disc changed while it runs.
- **A `.chd`**: the same disc compressed as a CHD of a CD ([`tools/chd.js`](tools/chd.js): hunks of eight sectors packed with zlib, the compressed map, the track's description) plays through the loader, the reader checking every hunk's checksum. By hand, once: the same with the hunks packed with LZMA, which is what chdman uses for a game's data as a rule (Python's `lzma` did the packing). Both are CHDs this project wrote from the format, not files chdman wrote.
- **The shelf and the covers** (app and loader 0.2.0, 2026-12-11; a Linux container, as root, x86-64): 64 checks pass on Node 8.17 and on Node 22, the real emulator among them (the Windows runs above are from before and were not made again). New among them: a PNG of every kind read to the same pixels, and ones that lie about their size refused (64 MB packed into 64 KB is given up on at once); a cover sent to the loader's page arriving in the library, what is no cover refused, a cover going with its game; the loader saying which games have a cover or brought a picture on their stick; the app asking for one, and the helper that reads it handing over a plain PNG file and nothing else; the shelf's steering and what it draws where. **The pictures above** are the app's own drawing code played into the kit's software canvas, not the car's renderer: its fonts and its GPU may place a line differently. **The app in the kit's emulator,** with the loader beside it: games and covers sent through the loader's page arriving on *Add games* and on the shelf, the covers fetched from the loader as the cards came on screen. (A game was not played there: this container runs as root, and the emulator will not run a game as root.) **The phone's page** was run in a desktop Chromium acting as a phone, with the cover collection stood in for: a game sent and its cover found under its first disc's name, a sheet and its track sent as one game and looked up once, no cover found, one picked by hand, one taken out again, a game removed with its cover. **Not tried: a real phone (iPhone Safari above all), the real collection from a phone on the car's Wi-Fi, and anything on a car.**
- **The app in the kit's emulator** (`npm run emu`): the menu, the three tabs, Pad Test from the list at "60 of 60 a second, 3% of a core", the QR code on *Add games*, the phone's page opened in a browser at a phone's size, and all four picture widths.

What has **not** run anywhere:

- **Any commercial game.** Only Pad Test: as a program file, on a disc the project makes, and that disc as a `.chd`.
- **A `.chd` that chdman wrote**, and one with music tracks: those are packed with FLAC, and a newer chdman can use zstd. Both readers are built in, and neither has been given a file.
- **A `.pbp`.** The loader's check for one is tested; the emulator's reader for it is PCSX-ReARMed's own, built in, and has not been given a file.
- **A real BIOS.** Only the emulator's stand-in.
- **A real gamepad** in this project. The reader is the NES and SNES loaders' (which an Xbox One S pad played on a car); the sticks and triggers it now passes on were tested against a stand-in.
- **A PlayStation 5 pad at all** (2026-12-10). Nobody has plugged one in, here or on a car. What it tells is read as the Linux kernel's driver reads it (`hid-playstation.c`), and the tests give the loader such reports through a stand-in. Not known: whether the pad tells its buttons without anything being asked of it first (the loader sends it nothing, and its helper could not send what a HID host asks at the start), and what a head unit makes of the pad's other three USB interfaces, which are a headset's. `node tools/pad-try.js --raw` reads a real one on a PC.
- **Sound to a loudspeaker.** The game's sound reaches the loader's player in the tests; nobody has heard it.
- **A phone.** The page was used from a desktop browser and from the tests.

The NES and SNES apps and their loaders, which this is made from, have run on one car: the Store installed them, a pad played, games came from a phone, sound was heard. That says the same ways are open here. It does not say a PlayStation runs there.

## What to try on the car

In this order: each step shows whether the next is worth taking. The app's log has the numbers:

```
ssh root@<address> "grep -e 'ps1' -e 'gamepad:' -e 'sound:' -e 'car audio:' /var/opt/public/oap/oap_<uid>/data/clucraft_ps1.log"
```

(`ls -d /var/opt/public/oap/oap_*/data/clucraft_ps1.log` finds the folder; the loader's own lines are in `journalctl -u clucraft-ps1-loader`.)

1. **Install *PS1*, then *PS1 game loader***, from the Store (source `clucraft/ps1-idrive`); restart the head unit once. Does the app open, and does the *Games* tab list Pad Test?
2. **The emulator's self-check.** The log's line `the emulator checked itself: ok ... 120 frames in N ms`. This is the first real question: does the recompiler's code run on the head unit at all (as the user `nobody`, with memory it may both write and run), and how fast. 2000 / N is how many times a PlayStation's speed the head unit manages on the lightest program there is (this PC: 22); a real game is many times that work, so a small number here means little is left for one. If it says `failed`, the app shows why: that line is what to report.
3. **Pad Test with the iDrive controller.** Its frame counter against a watch for a minute; the panel's line "60 of 60 a second, N% of a core". Then the four picture widths in the settings.
4. **The Xbox pad.** Every button lights its own light, the sticks move the two dots, the triggers light L2 and R2. Both sticks pressed in, or the Xbox button, go back to the list.
   **A PS5 pad** the same way, and it is the less certain one. Before plugging it in for a game, see what the head unit does with it at all: does anything about the sound change (the pad is also a USB headset)? Then Pad Test. If nothing lights, the loader's lines say how far it got: `journalctl -u clucraft-ps1-loader | grep gamepad` shows `gamepad: DualSense Wireless Controller (054c:0ce6) at ...` when it was found, and why its helper ended if it did.
5. **Sound, still in Pad Test.** Is it there, does the radio come back when the game is left?
6. **A game of your own from the phone**, a light one first (2D), as a `.zip`. How long does the upload take, does it start, at what speed? The panel shows "N of 60 a second" and how many pictures were not shown.
7. **A 3D game.** If it is slow: *High-resolution pictures* shrunk, *Second processor core* always, and the log's lines.
8. **A `.chd` out of your collection** (one with music tracks, if you have one), **a game of several discs, a `.pbp`, and a real BIOS**: each is a way no real file has gone yet.
9. **A USB stick** with a folder `ps1`.

## Try it in the emulator

Needs Node.js (any current version), git and Python 3; for the PlayStation emulator itself, Linux or Windows with WSL.

```
git clone --recurse-submodules https://github.com/clucraft/ps1-idrive.git
cd ps1-idrive
npm run setup
npm run emu
```

then open http://localhost:8077. `npm run emu` runs the kit's emulator of the head unit with the app in it, and the game loader beside it: as you, without a firewall. *Add games* then shows a code for this PC's own address; games go to `.cache/library`. `npm run emu -- --fake-core` uses a stand-in in place of the PlayStation emulator (a picture that shows the pad), where neither Linux nor WSL is to be had.

### Tests

```
npm test             this computer's Node
npm run test:node8   Node 8.17, the head unit's (downloaded once into .cache)
```

### Building

Everything a car installs is committed, so nothing has to be built to use it. To build it again:

| | builds | needs |
|---|---|---|
| `npm run build:core` | `loader/ps1-core` from `vendor/pcsx_rearmed` and `core/ps1_core.c` | zig 0.14.1 (`pip install --target .cache/py14 ziglang==0.14.1`) |
| `npm run build:padtest` | `loader/games/Pad_Test.exe` from `padtest/` | the same zig |
| `npm run build:usbpipe`, `build:sound` | `loader/ps1-usbpipe`, `loader/ps1-sound` | Go |
| `npm run build:store` | `store/`: the app as the MGU Store installs it | Python 3 |
| `npm run licenses` | the licence texts beside the app and the loader | |

`node core/build.js --check` says whether the committed emulator is what the source gives: two builds give the same bytes.

## On a car

From the [MGU Store](https://github.com/robertnisipeanu/mgu-store): Settings → **Add source**, `clucraft/ps1-idrive`; install *PS1*, then *PS1 game loader*, and restart the head unit once. The Store installs the package kept in [`store/`](store), adds BMW's SDK to it on the head unit, and installs the controller gate (`mgu-inputgate`) first when it is missing. A renderer has to be installed (the Store's own or the kit's).

It installs beside the NES and SNES apps and their loaders: every name is its own (`clucraft_ps1`, `clucraft-ps1-loader`, port 8495, log tag `OACB`).

### Publishing a new version to the Store

The Store installs what is committed in `store/`, not `app/`:

1. Raise `version` in `app/app.json`.
2. `npm run build:store`.
3. `npm test` fails if `store/` is not the `app/` beside it.
4. Commit `store/` with the change and push.

The loader is installed as it is in `loader/`. A change to it needs a new `version` in `loader/component.json` and `loader/service.js`.

## Known gaps

- **Everything on a car**, and speed above all: the head unit's Atom A3960 is a slow processor for a PlayStation. 2D games are the likelier ones to run at full speed.
- **Commercial games, a `.chd` from chdman, `.pbp`, a real BIOS, a real pad, audible sound:** see above.
- **Gamepads other than an Xbox One or Series pad or a PS5 pad on a cable** (no PS4 pad, nothing on Bluetooth), a second player, vibration, and analogue triggers (a trigger is a button here, as on a PlayStation pad).
- **A PAL game** runs at its 50 pictures a second on the 60 Hz screen, so it scrolls less smoothly.
- **Room for games:** they are kept on the head unit's own disk, in `/var/opt/clucraft-ps1-loader/library`. How much room a head unit has there is not known; the app's *Add games* tab shows it. A USB stick needs none.
- **Removing the loader** in the Store can be expected to remove its folder, games and memory cards included.
- **iDrive 8:** not tested.

## Repository layout

```
app/                  the app (Node 8): main.js and its parts
  game.js corelink.js   the connection to the emulator, and its packets
  library.js            the games' list, from the loader
  picture.js            the picture's widths
  pad.js controls.js    the gamepad and the iDrive controller as a PlayStation pad
  tabs.js phone.js qr.js  the drawn tabs, the phone's page, the QR code
  cards.js covers.js png.js addpage.js   the games' cards and their covers, the page "Add games"
                        (tabs.js, covers.js, png.js and addpage.js are the same files in the NES and SNES apps)
  sound.js caraudio.js  the sound's way to the loader, and the car's speakers
core/                 the emulator's frontend (ps1_core.c) and its build (build.js)
loader/               the PS1 game loader, as the Store installs it
  service.js page.js games.js unzip.js core.js pad.js sound.js nft.js
  covers.js pictures.js the games' covers: what is taken for one, and the helper that reads one for the app
  ps1-core              the emulator (built from vendor/pcsx_rearmed and core/)
  ps1-usbpipe ps1-sound the gamepad's reader and the sound's player (src/)
  games/Pad_Test.exe    the one game the project carries (padtest/)
padtest/              Pad Test's source
store/                the app's package for the MGU Store
test/                 the tests, and the stand-ins they use
tools/                setup, the emulator, builds; shots.js draws the pictures of the games screen in docs/
                      with the app's own code (sample/ has the made-up games and covers in them)
docs/                 those pictures
vendor/idrive7-apps   the app kit (submodule)
vendor/pcsx_rearmed   PCSX-ReARMed (submodule, unchanged)
mgu-repo.json         what the MGU Store reads
```

## Licence

This project's own code is under the MIT licence ([`LICENSE`](LICENSE)): the app, the loader's scripts and its two small programs, Pad Test, the tools and tests.

`loader/ps1-core`, the emulator, is a build of other people's work with this project's frontend, and is under the **GNU General Public License, version 3 or later**, which is what its parts allow together: PCSX-ReARMed (GPL-2.0-or-later), lightrec (LGPL-2.1-or-later), GNU lightning (LGPL-3.0-or-later), libchdr (BSD-3-Clause) and smaller ones. [`NOTICE`](NOTICE) lists them. Its complete source is this repository with its submodule `vendor/pcsx_rearmed`, and `npm run build:core` builds it. The app's package has no emulator in it.

No game and no console BIOS is in this repository or in anything it builds, and none may be added. "PlayStation" is a trademark of Sony Interactive Entertainment; BMW and iDrive are trademarks of BMW AG. This project is affiliated with neither.
