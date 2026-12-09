'use strict';
/**
 * picture.js - how big the game's picture is drawn on the screen, and where across it.
 *
 * A PlayStation game's picture is 240 lines high (480 in a few games' menus, more in a European game) and
 * anything from 256 to 640 pixels wide - and whatever its width, it was made to fill a TV screen four wide to
 * three high. The head unit's screen is far wider than that: 1920 x 720, less a column on the left that the
 * head unit keeps. So the picture is as high as the screen, three screen pixels to a line of 240, and the
 * setting "Picture width" says how wide:
 *
 *   tv       four wide to three high, as a TV showed it: 960 x 720. Circles are round.
 *   wide     16 to 10: 1152 x 720. A fifth wider than a TV had it.
 *   wider    16 to 9: 1280 x 720. A third wider.
 *   full     all the room the screen has: about 1790 x 720. Everything is nearly twice as wide as it was meant.
 *
 * None of them shows more of the game: a wider picture is the same picture, stretched. The stretching is the
 * graphics chip's (the renderer scales the image it is handed), so no width costs the app more than another.
 *
 *   size(pic, room, mode) -> { w, h }        pic: { w, h } as the emulator gives it; room: { w, h } free on the screen
 *   across(w, screen, left, panelAt, wanted) -> { x, side }
 *                                            at the right edge, with a panel left of it (side) when one is wanted
 *                                            and has room from panelAt on; else in the middle of what is free
 *
 * MIT. Runs on the head unit's Node 8.
 */
const MODES = ['tv', 'wide', 'wider', 'full'];
const SHAPE = { tv: 4 / 3, wide: 16 / 10, wider: 16 / 9 };
const PANEL = 600;                  // screen pixels the panel beside the picture wants at least

/** the lines the picture stands for: one of 480 lines is the 240 of a TV's two fields */
function lines(pic) { return pic.h > 300 ? pic.h / 2 : pic.h; }

function size(pic, room, mode) {
    const n = lines(pic);
    if (!(pic.w > 0 && n > 0 && room.w > 0 && room.h > 0)) return { w: 0, h: 0 };
    // whole screen pixels to a line where that nearly fills the height (240 lines: three each), else all of it
    const k = Math.floor(room.h / n);
    const h = k >= 1 && n * k >= room.h * 0.9 ? n * k : Math.floor(room.h);
    const w = SHAPE[mode] ? Math.round(h * SHAPE[mode]) : mode === 'full' ? Math.floor(room.w) : Math.round(h * SHAPE.tv);
    return { w: Math.min(w, Math.floor(room.w)), h };
}

function across(w, screen, left, panelAt, wanted) {
    const side = !!wanted && screen - w - panelAt >= PANEL;
    return { x: side ? screen - w : left + Math.round((screen - left - w) / 2), side };
}

module.exports = { MODES, PANEL, lines, size, across };
