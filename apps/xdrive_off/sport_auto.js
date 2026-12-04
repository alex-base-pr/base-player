'use strict';
/*
 * sport_auto.js - xDrive by the driving mode (setting "Sport+ = RWD", ships Off).
 *
 * Sport+ chosen -> xDrive off; Sport+ left -> back on (only if this module switched it off).
 * The switch runs through XDriveControl (same gate as the buttons: Stationary, the "xDrive control"
 * setting, the link, the DSC), so it is never sent while moving: a change made while driving waits
 * and is sent at the next stop. One attempt per change: a refusal is logged and not repeated.
 *
 * Read only: it listens to what the car already sends the head unit, no control unit is asked.
 *   - the driving mode: FES statusFESVehicleDynamicSwitchHMI.actualValueModeDrivingExperience
 *     (Sport+ = 2 / SPORT_EXPERT; plug-in hybrids 23 / PHEV_SPORT_PLUS)
 *   - the DSC's state: VehicleStabilizationManagement.StabilizationManagement, qualifierFunctionASC /
 *     qualifierFunctionFDR. How "DSC off" shows there is not known yet: the values are only logged
 *     ("auto: DSC ...") and shown, to be read on a car before a "Sport+ and DSC off" option is added.
 */
const FES = 'de.bmw.infotainment.drivingexcitement.FES';
const DSC = 'de.bmw.chassis.VehicleStabilizationManagement';
const SETTING = 'sportAuto';             // off | on
const TICK_MS = 1000;

/** Sport+ from the FES value (a wire number or a name); null when unknown / initialising. */
function isSportPlus(raw) {
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    const n = Number(raw);
    if (!isNaN(n)) return n === 0 || n >= 61 ? null : n === 2 || n === 23;
    const s = String(raw).toUpperCase();
    if (/UNGUELTIG|INIT|INVALID/.test(s)) return null;
    return /SPORT_EXPERT|SPORT_PLUS/.test(s);
}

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
        this.pending = null;            // 'off' | 'on': waiting for the gate (a stop)
        this.ownedOff = false;          // this module switched xDrive off
        this.busy = false;
        this.note = null;
        this.timer = null;
    }

    get on() { return this.settings && this.settings.get(SETTING) === 'on'; }

    async start() {
        if (this.settings && this.settings.onChange) {
            this.settings.onChange((key, value) => {
                if (key !== SETTING) return;
                this.pending = null; this.note = null;
                this.log.info('auto: Sport+ = RWD ' + value);
                if (value === 'on' && this.sport === true && !this.x.isOff()) this._want('off');
            });
        }
        this.log.info('auto: Sport+ = RWD ' + (this.on ? 'on' : 'off'));
        const sig = this.ctx.signals;
        if (sig && sig.watch) {
            const f = await sig.watch(FES, '1', { statusFESVehicleDynamicSwitchHMI: (v) => this.onMode(v && v.actualValueModeDrivingExperience) }, this.log);
            if (f && f.error) this.log.warn('auto: driving mode: ' + f.error);
            const d = await sig.watch(DSC, '1', { StabilizationManagement: (v) => this.onDsc(v) }, this.log);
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
        const was = this.sport;
        this.sport = sp;
        if (!this.on || was === sp) return;
        if (sp && !this.x.isOff()) this._want('off');
        else if (!sp && this.ownedOff) this._want('on');
        else this.pending = null;       // back to what it was before the change was sent
    }

    /** The DSC's state, logged on every change (how "DSC off" shows is to be read on a car). */
    onDsc(v) {
        if (!v) return;
        const next = { asc: v.qualifierFunctionASC, fdr: v.qualifierFunctionFDR };
        if (this.dsc && this.dsc.asc === next.asc && this.dsc.fdr === next.fdr) return;
        this.dsc = next;
        this.log.info('auto: DSC ASC ' + next.asc + ' FDR ' + next.fdr);
    }

    _want(what) {
        this.pending = what;
        this.note = what === 'off' ? 'Sport+: xDrive off at the next stop' : 'Sport+ left: xDrive back on at the next stop';
        this.log.info('auto: ' + this.note);
    }

    async tick() {
        if (!this.pending || this.busy || !this.on) return;
        if (this.x.blocker()) return;               // moving, no link, ... : wait (the gate decides)
        const what = this.pending;
        this.pending = null;
        this.busy = true;
        try {
            if (what === 'off') {
                await this.x.triggerOff('sport-auto');
                if (this.x.isOff()) { this.ownedOff = true; this.note = 'Sport+: xDrive off'; }
                else this.note = 'Sport+: xDrive off not taken (' + (this.x.note || 'refused') + ')';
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
        const dsc = this.dsc ? 'DSC ' + this.dsc.asc + '/' + this.dsc.fdr : 'DSC -';
        if (!this.on) return { text: 'Sport+ = RWD off (Settings) · mode ' + name + ' · ' + dsc };
        return { text: (this.note || 'Sport+ = RWD on') + ' · mode ' + name + ' · ' + dsc };
    }
}

module.exports = { SportAuto, isSportPlus, SETTING };
