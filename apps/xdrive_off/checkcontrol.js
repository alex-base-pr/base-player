'use strict';
/*
 * checkcontrol.js - the car's active Check Control messages, read only (as Fault Scanner in
 * cauliflowermossgrape/idrive7-apps reads them): which ones are on, and their names from the cluster.
 *
 *   - CheckControlMaster.basicList: { ccmId, activeState ('AKTIV' or 0 = on), requestorDiagAddr, reason }
 *   - KombiInterface_2 ccList / newCCMessage: { cCIdentifer (sic) / cCIdentifier, cCShortName / cCName, cCColor }
 *
 * Here to see what the car shows when DSC or DTC is switched off: every message that comes or goes is logged
 * ("cc: on <id> <name>" / "cc: off ..."), and the DSC / traction ones are shown on the page. Whether a
 * message stays on while DSC is off (and so could replace the learned DSC state) is to be read on a car.
 */
const MASTER = 'de.bmw.infotainment.checkcontrol.CheckControlMaster';
const KOMBI = 'de.bmw.infotainment.KombiInterface_2';
const DSC_NAME = /\bDSC\b|\bDTC\b|stabil|traction|traktion/i;

function walk(o, fn) {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach((x) => walk(x, fn)); return; }
    fn(o);
    Object.keys(o).forEach((k) => { if (o[k] && typeof o[k] === 'object') walk(o[k], fn); });
}

class CheckControl {
    constructor(ctx) {
        this.ctx = ctx;
        this.log = ctx.log;
        this.active = new Map();        // ccmId -> { ecu, reason }
        this.names = new Map();         // id (as text) -> name
        this.error = null;
    }

    async start() {
        const sig = this.ctx.signals;
        if (!sig || !sig.watch) return;
        const m = await sig.watch(MASTER, '1', { basicList: (v) => this.onList(v) }, this.log);
        if (m && m.error) { this.error = m.error; this.log.warn('cc: Check Control: ' + m.error); }
        const n = (v) => this.onNames(v);
        const k = await sig.watch(KOMBI, '1', { ccList: n, newCCMessage: n }, this.log);
        if (k && k.error) this.log.warn('cc: names: ' + k.error);
    }

    /** CheckControlMaster.basicList (exposed for the tests). */
    onList(v) {
        walk(v, (o) => {
            if (o.ccmId === undefined) return;
            const id = String(o.ccmId);
            const on = o.activeState === 'AKTIV' || o.activeState === 0;
            if (on && !this.active.has(id)) {
                this.active.set(id, { ecu: o.requestorDiagAddr, reason: o.reason });
                this.log.info('cc: on ' + this.label(id) + (o.requestorDiagAddr !== undefined ? ' from ' + o.requestorDiagAddr : ''));
            } else if (!on && this.active.has(id)) {
                this.active.delete(id);
                this.log.info('cc: off ' + this.label(id));
            }
        });
    }

    /** KombiInterface_2 names (exposed for the tests). */
    onNames(v) {
        walk(v, (o) => {
            const id = o.cCIdentifer !== undefined ? o.cCIdentifer : o.cCIdentifier;
            const nm = o.cCShortName || o.cCName;
            if (id === undefined || !nm) return;
            const key = String(id), name = String(nm).replace(/[\x00-\x1f\x7f]/g, '').trim();
            if (!name || this.names.get(key) === name) return;
            this.names.set(key, name);
            if (this.active.has(key)) this.log.info('cc: ' + key + ' is ' + name);
        });
    }

    label(id) { const n = this.names.get(String(id)); return String(id) + (n ? ' ' + n : ''); }

    /** The active messages: [{ id, name, dsc }], DSC / traction ones first. */
    list() {
        const out = [];
        this.active.forEach((_, id) => { const name = this.names.get(id) || null; out.push({ id, name, dsc: !!(name && DSC_NAME.test(name)) }); });
        return out.sort((a, b) => (b.dsc - a.dsc) || a.id.localeCompare(b.id));
    }

    /** One short line for the page: the DSC ones by name, the rest counted. */
    text() {
        const l = this.list();
        if (!l.length) return this.error ? 'CC -' : 'CC none';
        const dsc = l.filter((x) => x.dsc), rest = l.length - dsc.length;
        const shown = dsc.map((x) => x.id + ' ' + x.name);
        if (!dsc.length) return 'CC ' + l.slice(0, 3).map((x) => x.id + (x.name ? ' ' + x.name : '')).join(', ') + (l.length > 3 ? ' +' + (l.length - 3) : '');
        return 'CC ' + shown.join(', ') + (rest ? ' +' + rest + ' more' : '');
    }
}

module.exports = { CheckControl, DSC_NAME };
