'use strict';
// xDrive Off: what it sends to the car, and when it refuses. The DSC write leaves only
// with the setting on, the car stationary (speed < 0.5) and a second press.
const assert = require('assert'), fs = require('fs'), path = require('path');
const { XDriveControl } = require('../apps/xdrive_off/xdrive');
const { LimTrigger } = require('../apps/xdrive_off/lim_trigger');

function rig(live) {
    let clock = 1000;
    const sent = [], values = { xdrive: 'off' };
    let dbe1 = 0x01;                    // the DSC's LMV_FUNKTION: reads back what was written
    const log = { info() {}, warn() {}, error() {} };
    const ctx = { log, spec: { version: '0.1.0' }, settings: { get: (k) => values[k] } };
    const car = { data: () => Object.assign({ demo: false }, live) };
    const physical = async (ecu, sid, data) => {
        sent.push([ecu, sid].concat(data).map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join(' '));
        if (sid === 0x22 && data[0] === 0xF1 && data[1] === 0x50) return ecu === 0x29 ? [0x62, 0xF1, 0x50, 0x00, 0x0F, 0x28, 0x50] : [0x7F, 0x22, 0x31];
        if (sid === 0x22 && data[0] === 0xDB && data[1] === 0xE1) return [0x62, 0xDB, 0xE1, dbe1];
        if (sid === 0x22) return [0x7F, 0x22, 0x31];
        if (sid === 0x2E) { dbe1 = data[2]; return [0x6E, data[0], data[1]]; }
        return null;
    };
    const x = new XDriveControl(ctx, car, () => clock);
    const link = { available: true, diag: { physical } };
    return { x, sent, values, link, live, tick: (ms) => { clock += ms; } };
}
const writes = (sent) => sent.filter((s) => s.split(' ')[1] === '2E');

(async () => {
    // Off by default: nothing is read or written.
    let r = rig({ rpm: 700, speed: 0, stage: 'D' });
    await r.x.start(r.link);
    await r.x.requestOff(); await r.x.requestOff();
    assert.deepStrictEqual(r.sent, [], 'setting off: nothing is sent');

    // On, rolling in D: refused, no write.
    r = rig({ rpm: 900, speed: 12, stage: 'D' });
    r.values.xdrive = 'on';
    await r.x.start(r.link);
    assert.strictEqual(r.x.index, '0F2850', 'the DSC variant is identified');
    await r.x.requestOff(); await r.x.requestOff();
    assert.deepStrictEqual(writes(r.sent), [], 'moving: no write');
    assert(/stationary/i.test(r.x.view().blocker), 'the blocker names Stationary');

    // Speed unknown: refused.
    r.live.speed = null;
    await r.x.requestOff(); await r.x.requestOff();
    assert.deepStrictEqual(writes(r.sent), [], 'no speed signal: no write');

    // The gate is speed < 0.5: 0.5 km/h is refused.
    r.live.speed = 0.5;
    await r.x.requestOff(); await r.x.requestOff();
    assert.deepStrictEqual(writes(r.sent), [], '0.5 km/h: no write');

    // Stopped in D with the engine running (0F2850): first press asks, second sends DBE1 = 00.
    r.live.speed = 0;
    await r.x.requestOff();
    assert.deepStrictEqual(writes(r.sent), [], 'the first press only asks');
    r.tick(1000);
    await r.x.requestOff();
    assert.deepStrictEqual(writes(r.sent), ['29 2E DB E1 00'], 'the second press sends xDrive off to the DSC');

    // A late second press (after 6 s) asks again instead of sending.
    await r.x.requestOn(); r.tick(7000); await r.x.requestOn();
    assert.deepStrictEqual(writes(r.sent), ['29 2E DB E1 00'], 'a late confirm does not send');
    await r.x.requestOn();
    assert.deepStrictEqual(writes(r.sent), ['29 2E DB E1 00', '29 2E DB E1 01'], 'xDrive on: DBE1 = 01');

    // The LIM path runs the same gate: never while moving.
    r.live.speed = 5;
    await r.x.triggerOff();
    assert.strictEqual(writes(r.sent).length, 2, 'LIM gesture while moving: no write');

    // The steering-wheel gesture toggles: stationary, xDrive off requested -> the next fire switches it back on.
    r.live.speed = 0;
    await r.x.triggerToggle();
    assert.deepStrictEqual(writes(r.sent).slice(2), ['29 2E DB E1 00'], 'gesture with xDrive on: off');
    r.tick(4000);
    await r.x.triggerToggle();
    assert.deepStrictEqual(writes(r.sent).slice(2), ['29 2E DB E1 00', '29 2E DB E1 01'], 'gesture again: back on');
    r.live.speed = 3;
    await r.x.triggerToggle();
    assert.strictEqual(writes(r.sent).length, 4, 'gesture while moving: no write either way');

    // ---- LIM: hold 5 s, seen through the BDC's D081 (read only), learned once ----
    const IDLE = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const reply = (changes, base, did) => { const b = (base || IDLE).slice(); Object.keys(changes || {}).forEach((i) => { b[i] = changes[i]; }); return [0x62].concat(did || [0xD0, 0x81], b); };
    const limRig = (values) => {
        let clock = 0, fired = 0, armed = true;
        const listeners = [], vals = Object.assign({}, values), calls = [];
        const settings = { get: (k) => vals[k], set: (k, v) => { vals[k] = v; listeners.forEach((fn) => fn(k, v)); }, onChange: (fn) => listeners.push(fn) };
        const quiet = { info() {}, warn() {}, error() {} };
        const link = { available: true, read: async (addr, did) => { calls.push([addr, did]); return null; } };
        const lim = new LimTrigger({ log: quiet, settings }, { fire: () => { fired++; }, armed: () => armed, now: () => clock, link, setTimer: () => null });
        lim.start();
        const feed = async (changes, ms, base, did) => { clock += ms || 250; lim.onReply(reply(changes, base, did)); await Promise.resolve(); await Promise.resolve(); };
        return { lim, vals, calls, feed, fired: () => fired, setArmed: (a) => { armed = a; } };
    };

    // Off by default: the BDC is not even read.
    let L = limRig({});
    await L.lim.poll();
    assert.deepStrictEqual(L.calls, [], 'gesture off: nothing is read');

    // Learn: idle, then LIM held (byte 3 = 01, plus a "last key" byte 12 = 02 that latches), then release.
    L = limRig({ limGesture: 'learn' });
    await L.lim.poll();
    assert(L.calls.every((c) => c[0] === 0x40), 'only the BDC is asked');
    await L.feed({});                                   // idle
    for (let t = 0; t < 8; t++) await L.feed({ 3: 1, 12: 2 });
    await L.feed({ 12: 2 });                            // released: byte 3 back, byte 12 stays (latch)
    assert.strictEqual(L.vals.limSignature, 'D081:3=01', 'the latched byte is left out of the signature');
    assert.strictEqual(L.vals.limGesture, 'on', 'learning switches the gesture on');

    // On: a 5 s hold fires once; a shorter one does not.
    await L.feed({ 12: 2 });                            // first reply after the switch: new idle
    for (let t = 0; t < 12; t++) await L.feed({ 3: 1, 12: 2 });   // 3 s
    await L.feed({ 12: 2 });
    assert.strictEqual(L.fired(), 0, '3 s hold: nothing (4 s needed)');
    for (let t = 0; t < 22; t++) await L.feed({ 3: 1 });          // 5.25 s
    assert.strictEqual(L.fired(), 1, '5 s hold: xDrive off requested once');
    for (let t = 0; t < 30; t++) await L.feed({ 3: 1 });          // still held
    assert.strictEqual(L.fired(), 1, 'one fire per hold');
    await L.feed({ 3: 1 }, 0); L.lim.onReply(null);              // a missed poll keeps the hold state
    assert(L.lim.downAt > 0, 'no answer does not count as a release');

    // xDrive control off: the BDC is not polled for the gesture.
    L.setArmed(false); L.calls.length = 0;
    await L.lim.poll();
    assert.deepStrictEqual(L.calls, [], 'xDrive control off: no polling');

    // A 0.2.x signature without a DID prefix still means D081.
    L = limRig({ limGesture: 'on', limSignature: '3=01' });
    assert.deepStrictEqual(L.lim.signature, [[3, 1]], 'old signature kept for D081');

    // BDC_G05: D081 refused (7F 22 31) -> E4B4 LENKRAD_MFL_TASTEN, Cancel = byte 5 (STAT_FGR_OFF), no learning.
    const IDLE18 = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xFD, 0xFD, 0xFD, 0, 0, 0];
    const E4B4 = [0xE4, 0xB4];
    L = limRig({ limGesture: 'on' });
    L.lim.onReply([0x7F, 0x22, 0x31]);
    assert.strictEqual(L.lim.did, 0xE4B4, 'D081 refused: E4B4 is tried next');
    assert.notStrictEqual(L.lim.supported, false, 'one refusal is not the end');
    await L.lim.poll();
    assert.deepStrictEqual(L.calls[L.calls.length - 1], [0x40, 0xE4B4], 'the BDC is asked for E4B4');
    await L.feed({}, 250, IDLE18, E4B4);                          // idle
    for (let t = 0; t < 12; t++) await L.feed({ 5: 1 }, 250, IDLE18, E4B4);    // Cancel 3 s
    await L.feed({}, 250, IDLE18, E4B4);
    assert.strictEqual(L.fired(), 0, 'E4B4: 3 s hold does nothing');
    for (let t = 0; t < 22; t++) await L.feed({ 5: 1 }, 250, IDLE18, E4B4);    // Cancel 5.25 s
    assert.strictEqual(L.fired(), 1, 'E4B4: Cancel (FGR_OFF) held 5 s fires without learning');
    await L.feed({}, 250, IDLE18, E4B4);
    for (let t = 0; t < 22; t++) await L.feed({ 15: 1 }, 250, IDLE18, E4B4);   // LIM held
    assert.strictEqual(L.fired(), 1, 'E4B4: LIM (limiter) does not fire');

    // A BDC without either DID: the gesture says so and stops asking; a settings change checks again.
    L = limRig({ limGesture: 'learn' });
    L.lim.onReply([0x7F, 0x22, 0x31]);
    L.lim.onReply([0x7F, 0x22, 0x31]);
    assert.strictEqual(L.lim.supported, false);
    assert(/does not report/.test(L.lim.view().text));
    L.calls.length = 0; await L.lim.poll();
    assert.deepStrictEqual(L.calls, [], 'refused: no more requests');
    L.lim.settings.set('limGesture', 'on');
    assert.strictEqual(L.lim.supported, null, 'a settings change checks the BDC again');
    assert.strictEqual(L.lim.did, 0xD081);

    // The gesture goes through the same gate as the button: a fire while moving writes nothing.
    // (checked above: triggerOff() at 5 km/h sent no 2E)

    // The poll uses the kit's read-only link, never the writing Diag.
    const limSrc = fs.readFileSync(path.join(__dirname, '../apps/xdrive_off/lim_trigger.js'), 'utf8');
    assert(/require\('\.\/kit\/readonly-diag'\)/.test(limSrc) && !/require\('\.\/kit\/diag'\)|diaglink/.test(limSrc), 'LIM polling is read-only');

    // The screen keeps reading the mode: the app loop calls xdrive.tick().
    assert(/xdrive\.tick\(\)/.test(fs.readFileSync(path.join(__dirname, '../apps/xdrive_off/main.js'), 'utf8')), 'main loop polls DBE1 / DB32');

    // Sport+ = RWD: off by default; Sport+ -> off at the next stop (never while moving), left -> back on
    // only if it switched it off; one attempt per change; DSC values only logged.
    {
        const { SportAuto, isSportPlus } = require('../apps/xdrive_off/sport_auto');
        assert.strictEqual(isSportPlus(2), true); assert.strictEqual(isSportPlus('SPORT_EXPERT'), true);
        assert.strictEqual(isSportPlus(23), true); assert.strictEqual(isSportPlus(1), false);
        assert.strictEqual(isSportPlus(0), null); assert.strictEqual(isSportPlus(63), null);
        let T = 0;
        const mk = (setting, extra) => {
            const vals = Object.assign({ sportAuto: setting }, extra || {}), listeners = [], lines = [];
            const X = { off: false, moving: false, sent: [], accept: true, note: null,
                blocker() { return this.moving ? 'Needs: stationary' : null; },
                isOff() { return this.off; },
                async triggerOff(via) { this.sent.push('off ' + via); if (this.accept) this.off = true; },
                async triggerOn(via) { this.sent.push('on ' + via); if (this.accept) this.off = false; } };
            const ctx = { log: { info: (l) => lines.push(l), warn: (l) => lines.push(l), error() {} },
                settings: { get: (k) => vals[k], set: (k, v) => { vals[k] = v; listeners.forEach((f) => f(k, v)); }, onChange: (f) => listeners.push(f) } };
            const a = new SportAuto(ctx, { xdrive: X, setTimer: () => null, now: () => T });
            return { a, X, ctx, lines, vals };
        };
        let S = mk(undefined);
        await S.a.start(); S.a.onMode(1); S.a.onMode(2); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, [], 'Sport+ = RWD off: nothing sent');

        S = mk('on'); await S.a.start();
        S.a.onMode(1); S.X.moving = true; S.a.onMode(2); await S.a.tick(); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, [], 'Sport+ while moving: sent');
        S.X.moving = false; await S.a.tick(); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], 'Sport+: off once at the stop');
        S.a.onMode(1); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto', 'on sport-auto'], 'Sport+ left: back on');

        // xDrive already off by hand: Sport+ sends nothing, leaving it does not switch it on
        S = mk('on'); await S.a.start(); S.X.off = true;
        S.a.onMode(1); S.a.onMode(2); await S.a.tick(); S.a.onMode(1); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, [], 'already off: sent');

        // refused: one attempt, not repeated
        S = mk('on'); await S.a.start(); S.X.accept = false;
        S.a.onMode(1); S.a.onMode(2); await S.a.tick(); await S.a.tick(); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], 'refused: repeated');
        assert(/not taken/.test(S.a.view().text), S.a.view().text);

        // Sport+ and back before the stop: nothing sent
        S = mk('on'); await S.a.start(); S.X.moving = true;
        S.a.onMode(1); S.a.onMode(2); S.a.onMode(1); S.X.moving = false; await S.a.tick();
        assert.deepStrictEqual(S.X.sent, [], 'Sport+ and back while moving: sent');

        // DSC qualifiers: logged on change only
        S.a.onDsc({ qualifierFunctionASC: 0, qualifierFunctionFDR: 0 }); S.a.onDsc({ qualifierFunctionASC: 0, qualifierFunctionFDR: 0 });
        S.a.onDsc({ qualifierFunctionASC: 2, qualifierFunctionFDR: 1 });
        assert.strictEqual(S.lines.filter((l) => /^auto: DSC/.test(l)).length, 2);
        // Sport+ and DSC off: Sport+ alone sends nothing, DSC off (learned) with it does; DSC back on -> on
        const dsc = (asc, fdr) => ({ qualifierFunctionASC: asc, qualifierFunctionFDR: fdr });
        const learned = JSON.stringify({ on: [0, 0], off: [3, 2] });
        S = mk('dscoff', { dscOffSignature: learned }); await S.a.start();
        S.a.onDsc(dsc(0, 0)); S.a.onMode(1); S.a.onMode(2); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, [], 'Sport+ with DSC on: sent');
        S.a.onDsc(dsc(3, 2)); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], 'Sport+ and DSC off: off');
        assert(/\(off\)/.test(S.a.view().text), S.a.view().text);
        // a transient value (an intervention) keeps DSC off: nothing flips at the stop
        S.a.onDsc(dsc(4, 2)); await S.a.tick(); S.a.onDsc(dsc(3, 2)); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], 'transient DSC value flipped xDrive');
        S.a.onDsc(dsc(0, 0)); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto', 'on sport-auto'], 'DSC back on: on');
        S.a.onDsc(dsc(3, 2)); await S.a.tick(); S.a.onMode(1); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto', 'on sport-auto', 'off sport-auto', 'on sport-auto'], 'DSC off again, then Sport+ left: off, on');
        S = mk('dscoff', { dscOffSignature: learned }); await S.a.start();
        S.a.onDsc(dsc(3, 2)); S.a.onMode(1); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, [], 'DSC off without Sport+: sent');
        // only the fields that differ count: FDR changing alone means nothing when only ASC was learned
        S = mk('dscoff', { dscOffSignature: JSON.stringify({ on: [0, 1], off: [3, 1] }) }); await S.a.start();
        S.a.onMode(2); S.a.onDsc(dsc(3, 5)); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], 'ASC-only signature: FDR mattered');
        // values as names or numbers, any case: the same
        S = mk('dscoff', { dscOffSignature: JSON.stringify({ on: ['asc_on', 0], off: ['ASC_OFF', 2] }) }); await S.a.start();
        S.a.onMode(2); S.a.onDsc(dsc(' asc_off ', '2')); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], 'normalised values did not match');
        // a 0.5.0 signature (the off pair only) still works by exact match
        S = mk('dscoff', { dscOffSignature: '3/2' }); await S.a.start();
        S.a.onMode(2); S.a.onDsc(dsc(0, 0)); await S.a.tick(); S.a.onDsc(dsc(3, 2)); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], '0.5.0 signature');
        // dscoff not learned: nothing, and the page says so
        S = mk('dscoff'); await S.a.start(); S.a.onDsc(dsc(3, 2)); S.a.onMode(2); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, [], 'not learned: sent'); assert(/learn DSC off first/.test(S.a.view().text));

        // learning: DSC on, the button held through DTC (2.5 s) to DSC OFF: DSC OFF is kept, not DTC
        T = 0; S = mk('on'); await S.a.start(); S.a.onDsc(dsc(0, 0));
        S.ctx.settings.set('sportAuto', 'learnDsc');
        T = 500; S.a.onDsc(dsc(1, 0)); T = 3000; await S.a.tick();
        T = 3000; S.a.onDsc(dsc(3, 2)); T = 6000; await S.a.tick();
        assert.strictEqual(S.vals.dscOffSignature, undefined, 'learned before 4 s');
        T = 7100; await S.a.tick();
        assert.deepStrictEqual(JSON.parse(S.vals.dscOffSignature), { on: ['0', '0'], off: ['3', '2'] });
        assert.strictEqual(S.vals.sportAuto, 'dscoff');
        assert.deepStrictEqual(S.X.sent, [], 'learning sends nothing');
        // learned in Sport+ with DSC off: no switch for the learning itself, only for the next change
        T = 0; S = mk('learnDsc'); await S.a.start(); S.a.onMode(2); S.a.onDsc(dsc(0, 0));
        T = 1000; S.a.onDsc(dsc(3, 2)); T = 5100; await S.a.tick(); T = 6000; await S.a.tick();
        assert.strictEqual(S.vals.sportAuto, 'dscoff'); assert.deepStrictEqual(S.X.sent, [], 'learning switched xDrive');
        S.a.onMode(1); await S.a.tick(); S.a.onMode(2); await S.a.tick();
        assert.deepStrictEqual(S.X.sent, ['off sport-auto'], 'next change after learning');
        // DTC left so (a short press): DTC is learned only if it stays 4 s - a quick release back is not
        T = 0; S = mk('learnDsc'); await S.a.start(); S.a.onDsc(dsc(0, 0));
        T = 100; S.a.onDsc(dsc(1, 0)); T = 2500; S.a.onDsc(dsc(0, 0)); T = 9000; await S.a.tick();
        assert.strictEqual(S.vals.dscOffSignature, undefined, 'a flick learned');
        // the app saw the car start: the pair 3 s later is DSC on and never learned as off
        let cond = 5;
        T = 0; S = mk('on'); S.a.condition = () => cond; await S.a.start(); await S.a.tick();
        cond = 10; T = 1000; await S.a.tick(); S.a.onDsc(dsc(0, 0)); T = 4500; await S.a.tick();
        assert.strictEqual(S.a.startDsc, '0/0');
        S.a.onDsc(dsc(3, 2)); S.ctx.settings.set('sportAuto', 'learnDsc');      // learning started with DSC off ...
        T = 5000; S.a.onDsc(dsc(0, 0)); T = 9500; await S.a.tick();             // ... then switched on
        assert.strictEqual(S.vals.dscOffSignature, undefined, 'DSC on learned as off');
        assert(/Not learned/.test(S.a.view().text), S.a.view().text);
        // the app opened after DSC was switched off (no car start seen): the right learn is not refused
        T = 0; S = mk('on'); S.a.condition = () => 10; await S.a.start(); await S.a.tick();
        S.a.onDsc(dsc(3, 2)); T = 1000; S.a.onDsc(dsc(0, 0)); S.ctx.settings.set('sportAuto', 'learnDsc');
        T = 2000; S.a.onDsc(dsc(3, 2)); T = 6500; await S.a.tick();
        assert.deepStrictEqual(JSON.parse(S.vals.dscOffSignature).off, ['3', '2'], 'refused with no car start seen');
        // no DSC signal at all: nothing learned, and after 15 s the page says why
        T = 0; S = mk('learnDsc'); await S.a.start(); T = 16000; await S.a.tick();
        assert(/no DSC state/.test(S.a.view().text), S.a.view().text);
        // no change of the pair: nothing learned, xDrive untouched
        T = 0; S = mk('learnDsc'); await S.a.start(); S.a.onDsc(dsc(0, 0)); T = 60000; await S.a.tick();
        assert.strictEqual(S.vals.dscOffSignature, undefined); assert.deepStrictEqual(S.X.sent, []);

        const autoSrc = fs.readFileSync(path.join(__dirname, '../apps/xdrive_off/sport_auto.js'), 'utf8');
        assert(!/require\('\.\/(kit\/diag|diaglink|kit\/readonly-diag)'\)/.test(autoSrc), 'sport_auto asks no control unit');
    }

    // Check Control: active messages from CheckControlMaster, named from the cluster; DSC ones first; logged on change
    {
        const { CheckControl } = require('../apps/xdrive_off/checkcontrol');
        const lines = [];
        const c = new CheckControl({ log: { info: (l) => lines.push(l), warn: (l) => lines.push(l) } });
        assert.strictEqual(c.text(), 'CC none');
        c.onList({ basicList: [{ ccmId: 36, activeState: 'AKTIV', requestorDiagAddr: 41 }, { ccmId: 215, activeState: 1 }] });
        assert.deepStrictEqual(c.list().map((x) => x.id), ['36'], 'inactive taken as active');
        c.onNames({ ccList: [{ cCIdentifer: 36, cCShortName: 'DSC deactivated' }, { cCIdentifier: 50, cCName: 'Tyre pressure' }] });
        c.onList([{ ccmId: 50, activeState: 0 }]);
        assert.deepStrictEqual(c.list().map((x) => [x.id, x.dsc]), [['36', true], ['50', false]]);
        assert.strictEqual(c.text(), 'CC 36 DSC deactivated +1 more');
        c.onList([{ ccmId: 36, activeState: 'AKTIV' }]);          // the same again: not logged twice
        c.onList([{ ccmId: 36, activeState: 'NICHT_AKTIV' }]);
        assert.deepStrictEqual(c.list().map((x) => x.id), ['50']);
        assert.deepStrictEqual(lines, ['cc: on 36 from 41', 'cc: 36 is DSC deactivated', 'cc: on 50 Tyre pressure', 'cc: off 36 DSC deactivated']);
        const ccSrc = fs.readFileSync(path.join(__dirname, '../apps/xdrive_off/checkcontrol.js'), 'utf8');
        assert(!/require\('\.\/(kit\/diag|diaglink|kit\/readonly-diag)'\)/.test(ccSrc), 'checkcontrol asks no control unit');
    }
    console.log('xDrive Off: off by default, Stationary gate, double press, DBE1 00/01, Cancel learn + 4 s hold toggle (read-only), Sport+ = RWD at a stop (also with DSC off, learned), Check Control read passed');
})().catch((e) => { console.error(e); process.exit(1); });
