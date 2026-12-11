'use strict';
/**
 * cards.js - what a game's card says of its game, and the buttons it has (tabs.js draws both): this app's words.
 *
 *   const { about, actions } = cards({ resume: () => true, live: (game) => false, disc: (game) => ({ disc, discs }) or null });
 *   about(game, last)   { tag: over the game's name on the card in focus, lines: two under its picture there,
 *                         note: the one line a card out of focus has }
 *   actions(game)       its buttons, the first the one a press takes: [{ id: 'play' | 'fresh' | 'disc', label, icon, stay }]
 *
 * A game is the loader's (library.js): where it is, how many discs, how big, whether a place to carry on from
 * (state) and a memory card are kept of it. resume(): the setting "Carry on where the game was left";
 * live(game): the emulator holds this game right now; disc(game): the disc that is in, of a game of several
 * that the emulator holds (the next one goes in with the card's third button, as a hand would change it).
 */
const size = (n) => (n >= 1073741824 ? (n / 1073741824).toFixed(1) + ' GB' : Math.max(1, Math.round(n / 1048576)) + ' MB');

function cards(o) {
    /** the game the emulator holds as it stands, or one with a place to carry on from: it is carried on with */
    const carries = (g) => o.live(g) || (o.resume() && !!g.state);
    const where = (g) => (g.where === 'usb' ? 'USB stick' : g.where === 'own' ? 'Comes with the loader' : 'On the car');
    return {
        about(g, last) {
            const kept = [g.state ? 'Saved game' : null, g.card ? (g.state ? 'memory card' : 'Memory card') : null].filter(Boolean).join(' · ');
            const more = [g.discs > 1 ? g.discs + ' discs' : null, g.where !== 'own' && g.size > 0 ? size(g.size) : null].filter(Boolean);
            return {
                tag: last ? 'Played last' : g.state ? 'Saved game' : g.card ? 'Memory card' : 'Not played yet',
                lines: [kept || 'Not played yet', [where(g)].concat(more).join(' · ')],
                note: g.where === 'car' ? kept || (more.length ? more.join(' · ') : 'Not played yet') : [where(g)].concat(g.state ? ['saved game'] : more.slice(0, 1)).join(' · '),
            };
        },
        actions(g) {
            const list = carries(g) ? [{ id: 'play', label: 'Continue' }, { id: 'fresh', label: 'Start over' }] : [{ id: 'play', label: 'Play' }];
            const d = o.disc ? o.disc(g) : null;
            if (d) list.push({ id: 'disc', label: 'Disc ' + (d.disc + 1) + ' of ' + d.discs, icon: 'disc', stay: true });
            return list;
        },
    };
}

module.exports = { cards, size };
