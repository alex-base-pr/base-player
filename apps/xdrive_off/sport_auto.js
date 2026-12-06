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
 *     qualifierFunctionFDR. What "DSC off" sends there is not documented anywhere (the kit and Live Data
 *     show them raw), so it is learned: learnDsc chosen with DSC on, then the DSC button held until
 *     DSC OFF; the values the pair changes to and holds for 2 s are kept as "DSC off" (dscOffSignature).
 *     A pair that never changes means this car does not report DSC off there: nothing is learned.
 *     The first pair seen after the app starts is DSC on (the car switches DSC on at every start), so it
 *     is never learned as "off" (learning started with DSC already off, then switched on).
 */
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const DSC = 'de.bmw.chassis.VehicleStabilizationManagement';
const SETTING = 'sportAuto';             // off | on | dscoff | learnDsc
const SIGNATURE = 'dscOffSignature';     // learned "asc/fdr", kept in settings.json
const TICK_MS = 1000;
const LEARN_HOLD_MS = 2000;              // the new DSC pair held this long is "DSC off"

/** Sport+ from the FES value (a wire number or a name); null when unknown / initialising. */
function isSportPlus(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const n = Number(raw);
    if (!isNaN(n)) return n === 0 || n >= 61 ? null : n === 2 || n === 23;
    const s = String(raw).toUpperCase();
    if (/UNGUELTIG|INIT|INVALID/.test(s)) return null;
    return /SPORT_EXPERT|SPORT_PLUS/.test(s);
}

const sig = (d) => (d ? String(d.asc) + '/' + String(d.fdr) : null);

class SportAuto {
    /** opts: { xdrive (XDriveControl), now?, setTimer? } */
    constructor(ctx, opts) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.settings = ctx.settings;
        this.x = opts.xdrive;
        this.now = opts.now || (() => Date.now());
        this.setTimer = opts.setTimer || ((fn, ms) => { const t = setInterval(fn, ms); if (t.unref) t.unref(); return t; });
        this.mode = null;               // raw driving mode
        this.sport = null;              // true / false / null (unknown)
        this.dsc = null;                // { asc, fdr } raw, as the car sends them
        this.want = null;               // true: xDrive should be off (the condition holds), false, null: unknown
        this.pending = null;            // 'off' | 'on': waiting for the gate (a stop)
        this.ownedOff = false;          // this module switched xDrive off
        this.busy = false;
        this.note = null;
        this.learn = null;              // { from, cand, since }: learning DSC off
        this.firstDsc = null;           // the first DSC pair this run: DSC is on after every car start
        this.timer = null;
    }

    get setting() { const v = this.settings && this.settings.get(SETTING); return v === 'on' || v === 'dscoff' || v === 'learnDsc' ? v : 'off'; }
    get on() { return this.setting === 'on' || this.setting === 'dscoff'; }
    get signature() { const s = this.settings && this.settings.get(SIGNATURE); return typeof s === 'string' && s ? s : null; }

    /** DSC off now: true / false, null when not learned or not known yet. */
    dscOff() {
        if (!this.signature || !this.dsc) return null;
        return sig(this.dsc) === this.signature;
    }

    /** Should xDrive be off now: true / false / null (unknown). */
    _condition() {
        if (this.sport === null) return null;
        if (this.setting === 'on') return this.sport;
        if (this.setting === 'dscoff') {
            if (!this.sport) return false;
            const d = this.dscOff();
            return d === null ? null : d;
        }
        return null;
    }

    async start() {
        if (this.settings && this.settings.onChange) {
            this.settings.onChange((key, value) => {
                if (key !== SETTING) return;
                this.pending = null; this.note = null; this.learn = null; this.want = null;
                this.log.info('auto: Sport+ = RWD ' + value + (value === 'dscoff' ? ' (DSC off = ' + (this.signature || 'not learned') + ')' : ''));
                if (value === 'learnDsc') this._learnStart();
                else this._update();
            });
        }
        this.log.info('auto: Sport+ = RWD ' + this.setting + (this.signature ? ' (DSC off = ' + this.signature + ')' : ''));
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
        if (this.dsc && this.dsc.asc === next.asc && this.dsc.fdr === next.fdr) return;
        this.dsc = next;
        if (this.firstDsc === null) this.firstDsc = sig(next);
        this.log.info('auto: DSC ASC ' + next.asc + ' FDR ' + next.fdr + (this.signature ? (sig(next) === this.signature ? ' (DSC off)' : '') : ''));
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

    /* ---------------- learning DSC off ---------------- */
    _learnStart() {
        this.learn = { from: this.dsc ? sig(this.dsc) : null, cand: null, since: 0 };
        this.note = 'Learn: DSC on now? Hold the DSC button until DSC OFF';
        this.log.info('auto: learn DSC off from ' + (this.learn.from || 'unknown') + ' - hold the DSC button until DSC OFF');
    }

    _learnSeen(now) {
        const L = this.learn;
        if (!L) return;
        const s = sig(this.dsc);
        if (L.from === null) { L.from = s; return; }        // the first value seen is the start (DSC on)
        if (s === L.from) { L.cand = null; this.note = 'Learn: back to where it started · hold the DSC button until DSC OFF'; return; }
        L.cand = s; L.since = now;
        this.note = 'Learn: DSC changed to ' + s + ' · keep it so for 2 s';
    }

    _learnTick(now) {
        const L = this.learn;
        if (!L || !L.cand || now - L.since < LEARN_HOLD_MS) return;
        if (L.cand === this.firstDsc) {         // what the car started with: DSC on, not off
            this.log.warn('auto: learn refused - ' + L.cand + ' is what DSC showed at start (DSC on)');
            this.note = 'Not learned: ' + L.cand + ' is DSC on · start with DSC on, hold the button until DSC OFF';
            L.from = L.cand; L.cand = null;
            return;
        }
        this.settings.set(SIGNATURE, L.cand);
        this.log.info('auto: learned DSC off = ' + L.cand + ' (DSC on was ' + L.from + ')');
        this.learn = null;
        this.settings.set(SETTING, 'dscoff');      // resets the state through onChange
        this.note = 'DSC off learned (' + this.signature + ') · Sport+ and DSC off = RWD';
    }

    async tick() {
        if (this.setting === 'learnDsc') { this._learnTick(this.now()); return; }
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

module.exports = { SportAuto, isSportPlus, SETTING, SIGNATURE };
