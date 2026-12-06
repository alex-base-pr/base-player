'use strict';
/*
 * sport_auto.js - xDrive by the driving mode (setting "Sport+ = RWD", ships Off).
 *
 *   on        Sport+ chosen -> xDrive off; Sport+ left -> back on
 *   dscoff    the same, but only with Sport+ AND DSC off (the DSC state learned once, see below)
 *   learnDsc  learn what "DSC off" looks like on this car, then switches itself to dscoff
 * Back on only if this module switched it off.
 *
 * The switch runs through XDriveControl (same gate as the buttons: Stationary, the "xDrive control"
 * setting, the link, the DSC), so it is never sent while moving: a change made while driving waits
 * and is sent at the next stop. One attempt per change: a refusal is logged and not repeated.
 *
 * Read only: it listens to what the car already sends the head unit, no control unit is asked.
 *   - the driving mode: FES statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience
 *     (Sport+ = 2 / SPORT_EXPERT; plug-in hybrids 23 / PHEV_SPORT_PLUS)
 *   - the DSC's state: VehicleStabilizationManagement.StabilizationManagement, qualifierFunctionASC /
 *     qualifierFunctionFDR. What "DSC off" sends there is documented nowhere (the kit and Live Data show
 *     them raw), so it is learned.
 *
 * Learning: learnDsc chosen with DSC on, then the DSC button held until DSC OFF. The pair at the start
 * is "DSC on"; the pair it ends at, unchanged for 4 s, is "DSC off" (a DTC passed on the way, shorter
 * than that, is not taken). Only the fields that differ between the two are compared later, and DSC
 * counts as off when those fields show the off values and as on again only when they show the on values:
 * any other value (an intervention, a transient) keeps the last state, so it does not flip at stops.
 * The pair seen a few seconds after a car start the app saw itself is DSC on (the car starts with DSC on):
 * it is never learned as "off". A pair that never changes learns nothing.
 * Kept in settings.json as dscOffSignature: JSON { on: [asc, fdr], off: [asc, fdr] }. A 0.5.0 signature
 * ("asc/fdr", the off pair only) still works by exact match until learned again.
 */
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const DSC = 'de.bmw.chassis.VehicleStabilizationManagement';
const SETTING = 'sportAuto';             // off | on | dscoff | learnDsc
const SIGNATURE = 'dscOffSignature';
const TICK_MS = 1000;
const LEARN_SETTLE_MS = 4000;            // the last pair, unchanged this long, is "DSC off"
const LEARN_NO_SIGNAL_MS = 15000;        // no DSC pair this long while learning: say so
const START_SETTLE_MS = 3000;            // after a car start the DSC pair this much later is DSC on
const ON_CONDITIONS = [7, 8, 10];        // VehicleCondition: ignition on, READY_START, READY

/** Sport+ from the FES value (a wire number or a name); null when unknown / initialising. */
function isSportPlus(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const n = Number(raw);
    if (!isNaN(n)) return n === 0 || n >= 61 ? null : n === 2 || n === 23;
    const s = String(raw).toUpperCase();
    if (/UNGUELTIG|INIT|INVALID/.test(s)) return null;
    return /SPORT_EXPERT|SPORT_PLUS/.test(s);
}

/** One qualifier as text, the same whether it came as 3, '3' or ' asc_off ' (numbers as numbers, names upper case). */
function norm(v) {
    if (v === undefined || v === null) return '-';
    const s = String(v).trim();
    return s !== '' && !isNaN(Number(s)) ? String(Number(s)) : s.toUpperCase();
}
const pair = (d) => (d ? [norm(d.asc), norm(d.fdr)] : null);
const sig = (d) => (d ? pair(d).join('/') : null);

/** The stored signature: { on, off, keys } (keys: the fields that differ), or { legacy } for a 0.5.0 one. */
function parseSignature(s) {
    if (typeof s !== 'string' || !s) return null;
    if (s.charAt(0) !== '{') return { legacy: s.split('/').map(norm).join('/') };
    try {
        const j = JSON.parse(s);
        if (!Array.isArray(j.on) || !Array.isArray(j.off) || j.on.length !== 2 || j.off.length !== 2) return null;
        const on = j.on.map(norm), off = j.off.map(norm);
        const keys = [0, 1].filter((i) => on[i] !== off[i]);
        return keys.length ? { on, off, keys } : null;
    } catch (e) { return null; }
}
const showSignature = (p) => (!p ? null : p.legacy ? p.legacy : p.off.join('/') + ' (on ' + p.on.join('/') + ')');

class SportAuto {
    /** opts: { xdrive (XDriveControl), condition? () -> VehicleCondition | null, now?, setTimer? } */
    constructor(ctx, opts) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.settings = ctx.settings;
        this.x = opts.xdrive;
        this.condition = opts.condition || (() => (this.x && this.x.condition ? this.x.condition() : null));
        this.now = opts.now || (() => Date.now());
        this.setTimer = opts.setTimer || ((fn, ms) => { const t = setInterval(fn, ms); if (t.unref) t.unref(); return t; });
        this.mode = null;               // raw driving mode
        this.sport = null;              // true / false / null (unknown)
        this.dsc = null;                // { asc, fdr } raw, as the car sends them
        this.dscState = null;           // DSC off: true / false / null (not learned / not seen yet)
        this.want = null;               // true: xDrive should be off (the condition holds), false, null: unknown
        this.pending = null;            // 'off' | 'on': waiting for the gate (a stop)
        this.ownedOff = false;          // this module switched xDrive off
        this.busy = false;
        this.note = null;
        this.learn = null;              // { from, cand, since, at }: learning DSC off
        this.lastCond = null;           // VehicleCondition at the last tick
        this.startAt = null;            // a car start seen by the app: when
        this.startDsc = null;           // the DSC pair a few seconds after it: DSC on
        this.timer = null;
    }

    get setting() { const v = this.settings && this.settings.get(SETTING); return v === 'on' || v === 'dscoff' || v === 'learnDsc' ? v : 'off'; }
    get on() { return this.setting === 'on' || this.setting === 'dscoff'; }
    get signature() { return parseSignature(this.settings && this.settings.get(SIGNATURE)); }

    /** DSC off now: true / false, null when not learned or not known yet. */
    dscOff() { return this.signature ? this.dscState : null; }

    /** The DSC state from the pair: off / on values of the learned fields, anything else keeps the last. */
    _dscFrom(d) {
        const p = this.signature;
        if (!p || !d) return this.dscState;
        const v = pair(d);
        if (p.legacy) return v.join('/') === p.legacy;
        if (p.keys.every((i) => v[i] === p.off[i])) return true;
        if (p.keys.every((i) => v[i] === p.on[i])) return false;
        return this.dscState;
    }

    /** Should xDrive be off now: true / false / null (unknown). */
    _condition() {
        if (this.sport === null) return null;
        if (this.setting === 'on') return this.sport;
        if (this.setting === 'dscoff') {
            if (!this.sport) return false;
            return this.dscOff();
        }
        return null;
    }

    async start() {
        if (this.settings && this.settings.onChange) {
            this.settings.onChange((key, value) => {
                if (key !== SETTING) return;
                this.pending = null; this.note = null; this.learn = null; this.want = null;
                this.dscState = this.signature ? this._dscFrom(this.dsc) : null;
                this.log.info('auto: Sport+ = RWD ' + value + (value === 'dscoff' ? ' (DSC off = ' + (showSignature(this.signature) || 'not learned') + ')' : ''));
                if (value === 'learnDsc') this._learnStart();
                else this._update();
            });
        }
        this.log.info('auto: Sport+ = RWD ' + this.setting + (this.signature ? ' (DSC off = ' + showSignature(this.signature) + ')' : ''));
        if (this.setting === 'learnDsc') this._learnStart();
        const s = this.ctx.signals;
        if (s && s.watch) {
            const f = await s.watch(FES, '1', { statusFESVehicleDynamicSwitchHMI: (v) => this.onMode(v && v.actualValueModeDrivingExperience) }, this.log);
            if (f && f.error) this.log.warn('auto: driving mode: ' + f.error);
            const d = await s.watch(DSC, '1', { StabilizationManagement: (v) => this.onDsc(v) }, this.log);
            if (d && d.error) this.log.warn('auto: DSC state: ' + d.error);
        }
        this.timer = this.setTimer(() => { this.tick().catch((e) => this.log.warn('auto: ' + e)); }, TICK_MS);
    }

    stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

    /** The driving mode changed (exposed for the tests). */
    onMode(raw) {
        if (raw === undefined || String(raw) === String(this.mode)) return;
        this.mode = raw;
        const sp = isSportPlus(raw);
        this.log.info('auto: driving mode ' + raw + (sp === null ? ' (unknown)' : sp ? ' (Sport+)' : ''));
        if (sp === null) return;
        this.sport = sp;
        this._update();
    }

    /** The DSC's state (exposed for the tests): logged on every change, learned, and part of dscoff. */
    onDsc(v) {
        if (!v) return;
        const next = { asc: v.qualifierFunctionASC, fdr: v.qualifierFunctionFDR };
        if (this.dsc && sig(this.dsc) === sig(next)) return;
        this.dsc = next;
        const was = this.dscState;
        this.dscState = this._dscFrom(next);
        this.log.info('auto: DSC ASC ' + next.asc + ' FDR ' + next.fdr
            + (this.signature && this.dscState !== was ? (this.dscState ? ' (DSC off)' : ' (DSC on)') : ''));
        if (this.setting === 'learnDsc') this._learnSeen(this.now());
        else this._update();
    }

    /** The condition may have changed: off when it starts to hold, back on when it stops (if ours). */
    _update() {
        if (!this.on) return;
        const c = this._condition();
        if (c === null || c === this.want) return;
        this.want = c;
        if (c && !this.x.isOff()) this._want('off');
        else if (!c && this.ownedOff) this._want('on');
        else this.pending = null;       // back to what it was before the change was sent
    }

    _want(what) {
        this.pending = what;
        const why = this.setting === 'dscoff' ? 'Sport+ and DSC off' : 'Sport+';
        this.note = what === 'off' ? why + ': xDrive off at the next stop' : why + ' left: xDrive back on at the next stop';
        this.log.info('auto: ' + this.note);
    }

    /** A car start the app saw itself (the condition goes to ignition on / READY): the DSC pair soon after is DSC on. */
    _watchStart(now) {
        const c = this.condition();
        if (typeof c !== 'number') return;
        const onNow = ON_CONDITIONS.indexOf(c) >= 0;
        if (this.lastCond !== null && ON_CONDITIONS.indexOf(this.lastCond) < 0 && onNow) { this.startAt = now; this.startDsc = null; }
        this.lastCond = c;
        if (this.startAt !== null && now - this.startAt >= START_SETTLE_MS && this.dsc) {
            this.startDsc = sig(this.dsc);
            this.startAt = null;
            this.log.info('auto: DSC at the car start ' + this.startDsc + ' (DSC on)');
        }
    }

    /* ---------------- learning DSC off ---------------- */
    _learnStart() {
        const now = this.now();
        this.learn = { from: this.dsc ? sig(this.dsc) : null, cand: null, since: 0, at: now };
        this.note = 'Learn: DSC on now? Hold the DSC button until DSC OFF';
        this.log.info('auto: learn DSC off from ' + (this.learn.from || 'unknown') + ' - hold the DSC button until DSC OFF');
    }

    _learnSeen(now) {
        const L = this.learn;
        if (!L) return;
        const s = sig(this.dsc);
        if (L.from === null) { L.from = s; return; }        // the first value seen is the start (DSC on)
        if (s === L.from) { L.cand = null; this.note = 'Learn: back to where it started · hold the DSC button until DSC OFF'; return; }
        L.cand = s; L.since = now;                         // every change starts the 4 s again: the last one is kept
        this.note = 'Learn: DSC shows ' + s + ' · leave it so for 4 s';
    }

    _learnTick(now) {
        const L = this.learn;
        if (!L) return;
        if (!this.dsc) {
            if (now - L.at >= LEARN_NO_SIGNAL_MS) this.note = 'Learn: no DSC state from the car (see Log)';
            return;
        }
        if (!L.cand || now - L.since < LEARN_SETTLE_MS) return;
        if (this.startDsc !== null && L.cand === this.startDsc) {   // what the car started with: DSC on, not off
            this.log.warn('auto: learn refused - ' + L.cand + ' is what DSC showed at the car start (DSC on)');
            this.note = 'Not learned: ' + L.cand + ' is DSC on · start with DSC on, hold the button until DSC OFF';
            L.from = L.cand; L.cand = null;
            return;
        }
        const on = L.from.split('/'), off = L.cand.split('/');
        this.settings.set(SIGNATURE, JSON.stringify({ on, off }));
        this.log.info('auto: learned DSC off = ' + L.cand + ' (DSC on ' + L.from + ')');
        this.learn = null;
        this.settings.set(SETTING, 'dscoff');      // resets the state through onChange
        // learning is no request to switch: only the next change of Sport+ / DSC acts
        this.pending = null;
        this.want = this._condition();
        this.note = 'DSC off learned (' + showSignature(this.signature) + ') · Sport+ and DSC off = RWD';
    }

    async tick() {
        const now = this.now();
        this._watchStart(now);
        if (this.setting === 'learnDsc') { this._learnTick(now); return; }
        if (!this.pending || this.busy || !this.on) return;
        if (this.x.blocker()) return;               // moving, no link, ... : wait (the gate decides)
        const what = this.pending;
        this.pending = null;
        this.busy = true;
        try {
            if (what === 'off') {
                await this.x.triggerOff('sport-auto');
                if (this.x.isOff()) { this.ownedOff = true; this.note = 'xDrive off (' + (this.setting === 'dscoff' ? 'Sport+ and DSC off' : 'Sport+') + ')'; }
                else this.note = 'xDrive off not taken (' + (this.x.note || 'refused') + ')';
            } else {
                await this.x.triggerOn('sport-auto');
                if (!this.x.isOff()) { this.ownedOff = false; this.note = 'xDrive back on'; }
                else this.note = 'xDrive on not taken (' + (this.x.note || 'refused') + ')';
            }
            this.log.info('auto: ' + this.note);
        } finally { this.busy = false; }
    }

    view() {
        const name = this.mode === null ? '-' : this.sport ? 'Sport+' : String(this.mode);
        const d = this.dscOff();
        const dsc = this.dsc ? 'DSC ' + sig(this.dsc) + (d === true ? ' (off)' : '') : 'DSC -';
        const st = this.setting;
        if (st === 'off') return { text: 'Sport+ = RWD off (Settings) · mode ' + name + ' · ' + dsc };
        if (st === 'learnDsc') return { text: (this.note || 'Learn DSC off') + ' · ' + dsc };
        if (st === 'dscoff' && !this.signature) return { text: 'Sport+ and DSC off: learn DSC off first (Settings) · ' + dsc };
        const head = st === 'dscoff' ? 'Sport+ and DSC off = RWD' : 'Sport+ = RWD on';
        return { text: (this.note || head) + ' · mode ' + name + ' · ' + dsc };
    }
}

module.exports = { SportAuto, isSportPlus, parseSignature, SETTING, SIGNATURE };
