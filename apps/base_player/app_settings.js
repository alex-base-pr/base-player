'use strict';
/* Base Player — the app's settings as the backend sees them. GPL-3.0-or-later.
 * The frontend (main.js) owns the settings screen and mirrors what the native
 * processes need into one small file in the shared data folder; the backend
 * reads it when it starts a receiver or a player. */
const fs = require('fs'), path = require('path');
const NAME = 'base-player-settings.json';

/* dataDir: the folder that holds control.sock (…/data/airplay). */
function save(dataDir, settings) {
    try {
        try { fs.mkdirSync(dataDir, 0o700); } catch (e) { if (e.code !== 'EEXIST') throw e; }
        const file = path.join(dataDir, NAME), tmp = file + '.' + process.pid;
        fs.writeFileSync(tmp, JSON.stringify({ certDateTolerance: settings.certDateTolerance === true, webTv: settings.webTv === true,
            airplayIdentity: settings.airplayIdentity === 'classic' ? 'classic' : 'new' }) + '\n', { mode: 0o600 });
        fs.renameSync(tmp, file);
        return true;
    } catch (e) { return false; }
}

function read(dataDir, io) {
    try {
        const text = (io || fs).readFileSync(path.join(dataDir, NAME), 'utf8');
        return text.length < 4096 ? JSON.parse(text) || {} : {};
    } catch (e) { return {}; }
}
/* Off unless the file clearly says otherwise. */
const flag = (dataDir, key, io) => read(dataDir, io)[key] === true;
/* 'new' (AppleTV5,4) unless the file clearly asks for the classic receiver. */
const airplayIdentity = (dataDir, io) => read(dataDir, io).airplayIdentity === 'classic' ? 'classic' : 'new';
const certDateTolerance = (dataDir, io) => flag(dataDir, 'certDateTolerance', io);
const webTv = (dataDir, io) => flag(dataDir, 'webTv', io);

/* The day this version was made: set it to the release day, never a later one.
 * A car clock before it is surely behind; a clock ahead cannot be told from a
 * right one. One day of margin covers time zones. */
const BUILT = '2026-12-23';
const clockBehind = now => (now === undefined ? Date.now() : now) < Date.parse(BUILT + 'T00:00:00Z') - 86400000;
/* Certificate dates are forgiven when the setting says so, or by itself when
 * the clock is surely behind (chain, signature and host are still checked). */
const certDatesForgiven = (dataDir, io, now) => certDateTolerance(dataDir, io) || clockBehind(now);

module.exports = { save, certDateTolerance, certDatesForgiven, clockBehind, BUILT, webTv, airplayIdentity, NAME };
