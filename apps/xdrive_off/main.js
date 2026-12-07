'use strict';
/*
 * xDrive Off - standalone app.
 * Sends the DSC LMV_FUNKTION write (DBE1) to take xDrive to RWD while the car is stationary
 * (no Park required: "Stationary" is the hard gate, enforced inside xdrive.js). Behind the
 * "xDrive control" setting (default Off). Optional cruise Cancel-key gesture (hold 4 s: off, again: on) via lim_trigger.js.
 *
 * xdrive.js and diaglink.js are from cauliflowermossgrape/idrive7-apps (GPL-3.0); lim_trigger.js
 * and this file are new. The whole app is GPL-3.0-or-later. See NOTICE.
 */
const mgu = require('./kit/mgu');
const { Canvas } = require('./kit/canvas');
const Car = require('./kit/car');
const { DiagLink } = require('./diaglink');
const { XDriveControl } = require('./xdrive');
const { LimTrigger } = require('./lim_trigger');
const { SportAuto } = require('./sport_auto');
const { CheckControl } = require('./checkcontrol');

// The canvas screen's image is 1600 x 520 (the HMI draws the title bar and the button bar
// around it). A bigger canvas is cropped: draw inside this page only.
const W = 1600, H = 520, X0 = 60, X1 = 1540;

function col(t, k, fb) { return (t && t[k]) || fb; }

function draw(cv, t, v, lv, av) {
    cv.clear(col(t, 'bg0', '#0b0f14'));
    const cx = W / 2;
    const dim = col(t, 'dim', '#9fb1c6'), faint = col(t, 'dim', '#55657a'), warn = col(t, 'warn', '#ffb44d');
    cv.text('xDRIVE', cx, 52, 26, dim, { align: 'center', font: 'bold', spacing: 6 });

    // big mode word
    const mode = v.mode === 'RWD' ? 'RWD' : v.mode === 'AWD' ? 'xDRIVE (AWD)' : v.mode === 'REQUESTED' ? 'SENT' : '- - -';
    const modeCol = v.mode === 'RWD' ? col(t, 'accent', '#2f9bff')
        : v.mode === 'AWD' ? col(t, 'text', '#ffffff')
            : v.mode === 'REQUESTED' ? col(t, 'ok', '#49d1a8') : dim;
    cv.text(mode, cx, 150, 96, modeCol, { align: 'center', font: 'bold', spacing: 2 });

    // status / note / blocker
    let status = v.note || v.blocker || (v.enabled ? 'Ready' : 'Turn on "xDrive control" in Settings');
    let statusCol = v.noteType === 'warn' || v.blocker ? warn : dim;
    if (v.confirming && v.confirmWhat === 'off') { status = 'Press xDrive OFF again to confirm'; statusCol = warn; }
    if (v.busy) { status = 'Sending to the DSC...'; statusCol = dim; }
    cv.text(status, cx, 228, 26, statusCol, { align: 'center', font: 'label' });

    // the gate checks: one row of equal cells, a coloured dot before each label
    // (the kit's fonts have no check / cross glyphs)
    const checks = Array.isArray(v.checks) ? v.checks : [];
    if (checks.length) {
        const cell = (X1 - X0) / checks.length;
        const width = (s, z) => (cv.textWidth ? cv.textWidth(s, z, { font: 'label' }) : s.length * z * 0.5);
        const size = checks.every((c) => width(c.label, 20) + 30 <= cell) ? 20 : 17;
        checks.forEach((c, i) => {
            const cc = c.ok === true ? col(t, 'ok', '#49d1a8') : c.ok === false ? col(t, 'crit', '#ff5964') : faint;
            const gw = 22 + width(c.label, size), x = X0 + cell * i + (cell - gw) / 2;
            cv.circle(x + 7, 300 - 7, c.ok === null ? 4 : 7, cc);
            cv.text(c.label, x + 22, 300, size, cc, { font: 'label' });
        });
    }

    // variant line
    if (v.index) {
        const line = (v.unit || 'DSC') + ' ' + v.index + (v.tested ? ' · tested' : '') + (v.engineMayRun ? ' · engine-run OK' : '');
        cv.text(line, cx, 356, 18, faint, { align: 'center', font: 'label' });
    }

    // the LIM gesture: state, and the raw BDC D081 bytes while learning (what each button does)
    cv.fillRect(X0, 396, X1 - X0, 1, '#ffffff1a');
    const limLine = lv ? lv.text : 'xDrive OFF button';
    cv.text(limLine, cx, 444, 22, lv && lv.mode !== 'off' ? col(t, 'text', '#ffffff') : dim, { align: 'center', font: 'label' });
    if (lv && lv.mode === 'learn' && lv.raw) cv.text('BDC ' + (lv.bdc || '?') + ' · ' + lv.did + ' ' + lv.raw, cx, 482, 16, faint, { align: 'center', font: 'label' });
    else if (av) cv.text(av.text, cx, 482, 18, faint, { align: 'center', font: 'label' });
}

// The last log lines, shown on the page by the Log button (the kit keeps the full log only
// in a file on the head unit). Nothing here reads the VIN or ECU serials.
const LOG_KEEP = 200, LOG_SHOW = 18;

// The DSC / LMV reads traced for a minute after a switch (2 lines a second) would push the
// steering-wheel lines out of the on-screen log: they still go to the app log, not to the screen.
const pollNoise = (msg) => /^UDS -> \S+: 22 /.test(msg) || /^xdrive-diagnostic .*"event":"uds_result".*"request":"22/.test(msg);

function tapLog(log, lines, changed) {
    const out = {};
    ['debug', 'info', 'warn', 'error'].forEach((lvl) => {
        out[lvl] = (...a) => {
            const msg = a.map((x) => (x && x.message) || String(x)).join(' ');
            if (lvl !== 'debug' && !(lvl === 'info' && pollNoise(msg))) {
                const d = new Date(), p2 = (n) => ('0' + n).slice(-2);
                lines.push(p2(d.getHours()) + ':' + p2(d.getMinutes()) + ':' + p2(d.getSeconds()) + (lvl === 'info' ? '  ' : ' ' + lvl.toUpperCase() + ' ') + msg);
                if (lines.length > LOG_KEEP) lines.splice(0, lines.length - LOG_KEEP);
                changed();
            }
            return log[lvl] && log[lvl](...a);
        };
    });
    return out;
}

function drawLog(cv, t, lines) {
    cv.clear(col(t, 'bg0', '#0b0f14'));
    cv.text('LOG  ·  last ' + Math.min(LOG_SHOW, lines.length) + ' of ' + lines.length + ' lines  ·  press Log again to go back', X0, 34, 18, col(t, 'dim', '#55657a'), { font: 'label' });
    lines.slice(-LOG_SHOW).forEach((l, i) => {
        const c = / WARN | ERROR /.test(l) ? col(t, 'warn', '#ffb44d') : /lim|auto|cc:/i.test(l) ? col(t, 'text', '#ffffff') : col(t, 'dim', '#9fb1c6');
        cv.text(l.length > 150 ? l.slice(0, 149) + '...' : l, X0, 70 + i * 25, 18, c, { font: 'label', literal: true });
    });
}

mgu.run({
    async start(ctx) {
        const { ui, settings } = ctx;
        const lines = [];
        let showLog = false, loop = null;
        const log = tapLog(ctx.log, lines, () => { if (showLog && loop && loop.kick) loop.kick(); });
        const actx = Object.create(ctx, { log: { value: log } });     // the app's modules log through the tap
        const car = new Car(ctx, ['rpm', 'speed', 'gear', 'condition']);
        const xdrive = new XDriveControl(actx, car);
        const auto = new SportAuto(actx, { xdrive });
        const cc = new CheckControl(actx);
        const lim = new LimTrigger(actx, { fire: () => xdrive.triggerToggle(), armed: () => xdrive.enabled });

        const render = async () => {
            // DBE1 every 4 s and the front-axle torque (DB32) every 1 s: keeps RWD / AWD on screen current
            const r = xdrive.tick();
            if (r) r.then(repaint).catch((e) => log.error('xdrive', e));
            const t = ctx.theme ? ctx.theme() : {};
            const cv = (ctx.canvas && ctx.canvas(W, H)) || new Canvas(W, H);
            if (showLog) drawLog(cv, t, lines);
            else draw(cv, t, xdrive.view(), lim.view(), { text: auto.view().text + ' · ' + cc.text() });
            await ui.image('MAIN_GFX', cv);
        };
        const repaint = () => (loop && loop.kick ? loop.kick() : render());
        const act = (fn) => () => { const p = fn(); repaint(); return Promise.resolve(p).then(repaint).catch((e) => log.error('act', e)); };

        ui.onClick('BTN_XOFF', act(() => xdrive.requestOff()));
        ui.onClick('BTN_XON', act(() => xdrive.requestOn()));
        ui.onClick('BTN_LOG', () => { showLog = !showLog; repaint(); });

        loop = ctx.loop('MAIN', 20, render);

        // re-identify the DSC when a setting changes (e.g. xDrive control turned on)
        settings.onChange((key) => Promise.resolve(key === 'xdrive' && xdrive.refresh()).then(repaint).catch((e) => log.error('settings', e)));

        // bring up the diagnostic link and hand it to xDrive (read-only until a button/gesture)
        let link = null;
        try {
            link = await new DiagLink(ctx.signals, log, (ctx.spec && ctx.spec.config) || {}).init();
        } catch (e) { log.error('diag init', e); }
        await xdrive.start(link);
        // the link often comes up after boot: re-identify then
        if (link && link.onAvailable) link.onAvailable(() => xdrive.refresh().then(repaint).catch((e) => log.error('link', e)));

        await render();
        // the BDC is polled only now: the page is up and the DSC identified (both share the diagnostic link)
        setTimeout(() => lim.start(), 3000);
        setTimeout(() => auto.start().catch((e) => log.error('auto', e)), 3000);
        setTimeout(() => cc.start().catch((e) => log.error('cc', e)), 3000);
        log.info('xdrive_off ready (link=' + (link && link.available ? 'up' : 'down') + ')');
    },
});
