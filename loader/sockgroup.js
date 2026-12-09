'use strict';
/**
 * sockgroup.js - who may talk to the loader: the PS1 app, and nobody else.
 *
 * The control socket is root's alone when systemd makes it. Every app on the head unit runs as a user of its
 * own, whose group owns the app's folder; the socket gets that group of the PS1 app (root:<group>, 0660), so
 * no other app can ask for the page. While the PS1 app is not installed the socket stays root's (0600).
 *
 *   node sockgroup.js [socket]      the socket unit's ExecStartPost; the service does the same at each start
 *
 * Part of the PS1 game loader (ps1-idrive, MIT).
 */
const fs = require('fs');
const { findApp } = require('./games');

const SOCKET = '/run/clucraft-ps1-loader.sock';

/** -> the group the socket now has, or null when it is root's alone */
function give(socket, oapDir) {
    const app = findApp(oapDir);
    if (!app || !app.gid) {
        fs.chownSync(socket, 0, 0);
        fs.chmodSync(socket, 0o600);
        return null;
    }
    fs.chownSync(socket, 0, app.gid);
    fs.chmodSync(socket, 0o660);
    return app.gid;
}

if (require.main === module) {
    // (always ends well: a failed ExecStartPost would fail the socket)
    try {
        const gid = give(process.argv[2] || SOCKET, process.env.PS1_LOADER_OAP);
        console.log('clucraft-ps1-loader: the socket is ' + (gid === null ? 'root\'s alone (the PS1 app is not installed)' : 'open to group ' + gid + ', the PS1 app\'s'));
    } catch (e) { console.log('clucraft-ps1-loader: socket: ' + e.message); }
    process.exit(0);
}

module.exports = { SOCKET, give };
