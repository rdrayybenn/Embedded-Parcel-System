// Parcel Box API router. Mount in your existing Express app (behind the Cloudflare tunnel):
//   const parcelApi = require('./parcel-api');
//   app.use(express.json());
//   app.use('/api', parcelApi({ requireOwner: yourExistingAuthMiddleware }));
// Env: DEVICE_KEY (shared secret, must equal Config.h DEVICE_KEY), DB_FILE (default ./parcel-db.json)
const express = require('express');
const fs = require('fs');
const crypto = require('crypto');

const SALT = process.env.PASS_SALT || 'pareceive|'; // must equal PASS_SALT in Config.h
const UNLOCK_TTL_MS = 2 * 60 * 1000;
const FILE = process.env.DB_FILE || './parcel-db.json';

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); }
  catch { return { seq: 1, logs: [], sleep: [], telemetry: [], state: {}, cfg: { mode: 'AUTO', rfid_uid: '', passcode_hash: '', unlock: null, test: null } }; }
}
const db = load();
let timer = null;
function saveSoon() {
  if (timer) return;
  timer = setTimeout(() => { timer = null; fs.writeFile(FILE + '.tmp', JSON.stringify(db), (e) => { if (!e) fs.rename(FILE + '.tmp', FILE, () => {}); }); }, 1000);
}
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const authLabel = (e) => e.auth === 'OTP' ? `Rider code ${e.otp || ''}`.trim() : e.auth === 'RFID' ? 'Owner RFID' : e.auth === 'PASSCODE' ? 'Owner passcode'
  : e.auth === 'REMOTE' ? 'Remote unlock (web)' : e.auth === 'MANUAL' ? 'Manual / forced' : e.auth === 'UNAUTHORIZED' ? 'Unauthorized opening' : (e.auth || '');
const cleanName = (n) => String(n).replace(/[^ -~]|[,$*]/g, '').trim().slice(0, 16);
const tsOf = (epoch, fallback) => (epoch > 0 ? epoch * 1000 : fallback);

module.exports = function parcelApi({ requireOwner } = {}) {
  const owner = requireOwner || ((req, res, next) => next());   // REPLACE with real auth in production
  const r = express.Router();

  const deviceAuth = (req, res, next) => {
    const k = Buffer.from(String(req.get('X-Device-Key') || ''));
    const want = Buffer.from(process.env.DEVICE_KEY || '');
    if (!want.length || k.length !== want.length || !crypto.timingSafeEqual(k, want)) return res.status(401).json({ error: 'bad device key' });
    next();
  };

  // ---------------- device endpoints ----------------
  r.post('/device/sync', deviceAuth, (req, res) => {
    const b = req.body || {}, now = Date.now(), cfg = db.cfg;
    const prev = db.state || {};
    db.state = { ...b, last_seen: now, door_changed: prev.door === b.door && prev.door_changed ? prev.door_changed : now };
    db.otpMap = db.otpMap || {};
    const seen = {};
    for (const o of b.otps || []) {                       // dashboard "RIDER OTP" card: most recently changed code
      seen[o.code] = o.status;
      if (db.otpMap[o.code] !== o.status) db.otpLast = { code: o.code, status: o.status === 'EXPIRED' && db.otpMap[o.code] === 'USED' ? 'USED' : o.status, ts: now };
    }
    db.otpMap = seen;
    if (b.periodic) { db.telemetry.push({ ts: now, mode: b.mode, door: b.door, ir: b.ir, weight_g: b.weight_g }); if (db.telemetry.length > 500) db.telemetry.shift(); }
    if (b.ack_unlock && cfg.unlock && cfg.unlock.id === b.ack_unlock.id) { cfg.unlock = null; }
    if (b.ack_test && cfg.test && cfg.test.id === b.ack_test.id) { cfg.test = null; }
    if (cfg.unlock && now > cfg.unlock.expires) cfg.unlock = null;
    saveSoon();
    res.json({
      mode: cfg.mode, rfid_uid: cfg.rfid_uid, passcode_hash: cfg.passcode_hash, owner_name: cfg.owner_name || '',
      unlock: cfg.unlock ? { id: cfg.unlock.id, ttl_s: Math.max(0, Math.round((cfg.unlock.expires - now) / 1000)) } : null,
      test: cfg.test ? { id: cfg.test.id, target: cfg.test.target } : null,
    });
  });

  r.post('/device/events', deviceAuth, (req, res) => {
    const now = Date.now(); let n = 0;
    for (const e of (req.body && req.body.events) || []) {
      if (e.kind === 'sleep') {
        db.sleep.push({ id: db.seq++, reason: e.reason, sleep_start: tsOf(e.sleep_start, now - (e.duration_ms || 0)), wake: tsOf(e.wake, now), duration_ms: e.duration_ms || 0 });
        if (db.sleep.length > 1000) db.sleep.shift();
      } else {
        const closed = tsOf(e.closed, now);
        db.logs.push({ id: db.seq++, opened: e.opened > 0 ? e.opened * 1000 : null, closed, weight_g: e.weight_g ?? null,
          ir_confirmed: e.ir_confirmed ?? null, auth: e.auth || '', auth_label: authLabel(e), event: e.event || 'Door event', otp: e.otp || '', result: e.result || '', received: now });
        if (db.logs.length > 5000) db.logs.shift();
      }
      n++;
    }
    saveSoon();
    res.json({ ok: true, accepted: n });
  });

  // ---------------- owner / dashboard endpoints ----------------
  r.get('/state', owner, (req, res) => {
    const s = db.state || {}, now = Date.now();
    res.json({
      online: !!s.last_seen && now - s.last_seen < 8000, last_seen: s.last_seen || null,
      reed: s.door === 'OPEN' ? 'OPEN' : 'LOCKED', ir: s.ir ? 'PARCEL PRESENT' : 'NO PARCEL', weight_g: s.weight_g ?? 0,
      device_mode: s.mode || null, desired_mode: db.cfg.mode, uno_awake: !!s.uno_awake, queued: s.queued || 0,
      reed_updated: s.door_changed || s.last_seen || null,
      otp_summary: db.otpLast || null,                    // { code, status, ts }
      otps: s.otps || [], rfid_uid: db.cfg.rfid_uid, owner_name: db.cfg.owner_name || '', passcode_set: !!db.cfg.passcode_hash,
      unlock_pending: !!(db.cfg.unlock && now < db.cfg.unlock.expires),
    });
  });

  r.get('/logs', owner, (req, res) => res.json(filterLogs(req.query)));
  r.get('/logs.csv', owner, (req, res) => {
    const rows = filterLogs(req.query);
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const iso = (t) => (t ? new Date(t).toISOString() : '');
    const csv = ['OPENED,CLOSED,WEIGHT (G),IR CONFIRMED,AUTH METHOD,EVENT,OTP,RESULT']
      .concat(rows.map((l) => [iso(l.opened), iso(l.closed), l.weight_g ?? '', l.ir_confirmed == null ? '' : l.ir_confirmed ? 'YES' : 'NO', l.auth_label || l.auth, l.event, l.otp, l.result].map(q).join(','))).join('\n');
    res.set({ 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="parcel-log.csv"' }).send(csv);
  });
  function filterLogs(qs) {
    const s = (qs.search || '').toLowerCase(), ev = qs.event || '';
    const from = qs.from ? Date.parse(qs.from + 'T00:00:00') : -Infinity, to = qs.to ? Date.parse(qs.to + 'T23:59:59') : Infinity;
    return db.logs.filter((l) => (!ev || l.event === ev) && l.closed >= from && l.closed <= to && (!s || JSON.stringify(l).toLowerCase().includes(s))).sort((a, b) => b.closed - a.closed);
  }

  r.get('/sleep-log', owner, (req, res) => res.json(db.sleep.slice().reverse()));

  r.post('/rfid', owner, (req, res) => {
    const uid = String((req.body && req.body.uid) || '').replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (uid.length < 8 || uid.length > 20) return res.status(400).json({ error: 'UID must be 8-20 hex chars' });
    db.cfg.rfid_uid = uid;
    if (req.body && typeof req.body.name === 'string') db.cfg.owner_name = cleanName(req.body.name);
    saveSoon(); res.json({ ok: true, rfid_uid: uid, owner_name: db.cfg.owner_name || '' });
  });
  // Name shown on the box LCD as "Welcome, <name>" after an owner unlock (card, passcode or web)
  r.post('/owner-name', owner, (req, res) => {
    const n = cleanName((req.body && req.body.name) || '');
    if (!n) return res.status(400).json({ error: 'name required (max 16 chars)' });
    db.cfg.owner_name = n; saveSoon(); res.json({ ok: true, owner_name: n });
  });
  r.delete('/rfid', owner, (req, res) => { db.cfg.rfid_uid = ''; saveSoon(); res.json({ ok: true }); });

  r.post('/passcode', owner, (req, res) => {
    const p = String((req.body && req.body.passcode) || '');
    if (!/^\d{6}$/.test(p)) return res.status(400).json({ error: 'passcode must be exactly 6 digits' });
    db.cfg.passcode_hash = sha(SALT + p); saveSoon(); res.json({ ok: true });
  });

  r.post('/unlock', owner, (req, res) => {
    db.cfg.unlock = { id: db.seq++, expires: Date.now() + UNLOCK_TTL_MS };   // one-shot, cleared on device ack
    saveSoon(); res.json({ ok: true, expires_in_s: UNLOCK_TTL_MS / 1000 });
  });

  r.post('/mode', owner, (req, res) => {
    const m = String((req.body && req.body.mode) || '').toUpperCase();
    if (!['AUTO', 'MAINTENANCE', 'SLEEP'].includes(m)) return res.status(400).json({ error: 'mode must be AUTO | MAINTENANCE | SLEEP' });
    db.cfg.mode = m; saveSoon(); res.json({ ok: true, mode: m });       // AUTO after SLEEP = WAKE
  });

  r.post('/maintenance/test', owner, (req, res) => {
    const t = String((req.body && req.body.target) || '').toUpperCase();
    if (!['SOLENOID', 'BUZZER', 'LCD', 'TARE'].includes(t)) return res.status(400).json({ error: 'bad target' });
    if (db.cfg.mode !== 'MAINTENANCE') return res.status(409).json({ error: 'switch to MAINTENANCE first' });
    db.cfg.test = { id: db.seq++, target: t }; saveSoon(); res.json({ ok: true });
  });

  return r;
};
