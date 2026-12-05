const express = require('express');
const crypto = require('crypto');
const { deviceRef, defaultConfig, getConfig, nextId } = require('./firebase-store');

const UNLOCK_TTL_MS = 2 * 60 * 1000;
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const asyncRoute = (handler) => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
const authLabel = (event) => event.auth === 'OTP' ? `Rider code ${event.otp || ''}`.trim()
  : event.auth === 'RFID' ? 'Owner RFID'
    : event.auth === 'PASSCODE' ? 'Owner passcode'
      : event.auth === 'REMOTE' ? 'Remote unlock (web)'
        : event.auth === 'MANUAL' ? 'Manual / forced'
          : event.auth === 'UNAUTHORIZED' ? 'Unauthorized opening'
            : (event.auth || '');
const cleanName = (name) => String(name).replace(/[^ -~]|[,$*]/g, '').trim().slice(0, 16);
const tsOf = (epoch, fallback) => (Number(epoch) > 0 ? Number(epoch) * 1000 : fallback);

function stableEventId(event) {
  return crypto.createHash('sha256').update(JSON.stringify(event)).digest('hex');
}

function eventRecord(event, id, now) {
  if (event.kind === 'sleep') {
    return {
      id,
      reason: event.reason || '',
      sleep_start: new Date(tsOf(event.sleep_start, now - (event.duration_ms || 0))).toISOString(),
      wake: new Date(tsOf(event.wake, now)).toISOString(),
      duration_ms: Number(event.duration_ms) || 0,
      received_at: new Date(now).toISOString(),
    };
  }

  const closed = tsOf(event.closed, now);
  const eventName = event.event || 'Door event';
  const eventType = event.auth === 'UNAUTHORIZED'
    ? 'INTRUSION_ALERT'
    : eventName === 'Deposit'
      ? 'DEPOSIT'
      : eventName === 'Retrieval'
        ? 'RETRIEVAL'
        : 'DOOR_EVENT';

  return {
    id,
    weight_grams: event.weight_g ?? null,
    door_status: 'CLOSED',
    door_opened_at: event.opened > 0 ? new Date(event.opened * 1000).toISOString() : null,
    door_closed_at: new Date(closed).toISOString(),
    rfid_uid: event.rfid_uid || null,
    ir_parcel_present: event.ir_confirmed ?? null,
    rider_code_used: event.auth === 'OTP' ? (event.otp || null) : null,
    event_type: eventType,
    timestamp: new Date(closed).toISOString(),
    auth_method: authLabel(event),
    auth: event.auth || '',
    event: eventName,
    otp: event.otp || '',
    result: event.result || '',
    received_at: new Date(now).toISOString(),
  };
}

function mapValues(value) {
  return Object.values(value || {});
}

function filterLogs(query, logs) {
  const search = String(query.search || query.q || '').toLowerCase();
  const event = String(query.event || query.event_type || '').toUpperCase();
  const from = query.from ? Date.parse(query.from) : -Infinity;
  const to = query.to ? Date.parse(query.to) : Infinity;
  return logs
    .filter((log) => {
      const time = Date.parse(log.timestamp || log.closed || '');
      const typeMatches = !event || log.event_type === event || log.event === event;
      return typeMatches && time >= from && time <= to
        && (!search || JSON.stringify(log).toLowerCase().includes(search));
    })
    .sort((a, b) => Date.parse(b.timestamp || b.closed || 0) - Date.parse(a.timestamp || a.closed || 0));
}

module.exports = function parcelApi({ requireOwner } = {}) {
  const owner = requireOwner || ((req, res) => res.status(401).json({ error: 'Owner authentication is not configured' }));
  const router = express.Router();

  const deviceAuth = (req, res, next) => {
    const provided = Buffer.from(String(req.get('X-Device-Key') || ''));
    const expected = Buffer.from(process.env.DEVICE_KEY || '');
    if (!expected.length || provided.length !== expected.length || !crypto.timingSafeEqual(provided, expected)) {
      return res.status(401).json({ error: 'bad device key' });
    }
    return next();
  };

  router.post('/device/sync', deviceAuth, asyncRoute(async (req, res) => {
    const body = req.body || {};
    const { mode_override: modeOverride, ...telemetry } = body;
    if (modeOverride != null && modeOverride !== 'AUTO') {
      return res.status(400).json({ error: "mode_override must be 'AUTO'" });
    }
    const now = Date.now();
    const stateRef = deviceRef.child('state');
    const previous = (await stateRef.get()).val() || {};
    const configRef = deviceRef.child('config');
    const metaRef = deviceRef.child('meta');

    await stateRef.set({
      ...telemetry,
      last_seen: now,
      door_changed: previous.door === body.door && previous.door_changed ? previous.door_changed : now,
    });

    const otpMapRef = metaRef.child('otp_map');
    const previousOtpMap = (await otpMapRef.get()).val() || {};
    const nextOtpMap = {};
    let otpLast = null;
    for (const otp of Array.isArray(body.otps) ? body.otps : []) {
      if (!otp || typeof otp.code !== 'string') continue;
      nextOtpMap[otp.code] = otp.status;
      if (previousOtpMap[otp.code] !== otp.status) {
        otpLast = {
          code: otp.code,
          status: otp.status === 'EXPIRED' && previousOtpMap[otp.code] === 'USED' ? 'USED' : otp.status,
          ts: now,
        };
      }
    }
    await otpMapRef.set(nextOtpMap);
    if (otpLast) await metaRef.child('otp_last').set(otpLast);

    await configRef.transaction((current) => {
      const config = { ...defaultConfig, ...(current || {}) };
      if (modeOverride === 'AUTO') config.mode = 'AUTO';
      if (body.ack_unlock && config.unlock && config.unlock.id === body.ack_unlock.id) {
        config.last_unlock = {
          id: config.unlock.id,
          result: body.ack_unlock.result || '',
          reported_at: now,
        };
        config.unlock = null;
      }
      if (body.ack_test && config.test && config.test.id === body.ack_test.id) {
        config.last_test = {
          id: config.test.id,
          target: config.test.target,
          result: body.ack_test.result || '',
          weight_g: Number.isFinite(Number(body.weight_g)) ? Number(body.weight_g) : null,
          ir: typeof body.ir === 'boolean' ? body.ir : null,
          reported_at: now,
        };
        config.test = null;
      }
      if (config.unlock && now > config.unlock.expires) {
        config.last_unlock = { id: config.unlock.id, result: 'EXPIRED', reported_at: now };
        config.unlock = null;
      }
      return config;
    });

    const config = await getConfig();
    res.json({
      mode: config.mode,
      ...(modeOverride === 'AUTO' ? { mode_override_ack: 'AUTO' } : {}),
      rfid_uid: config.rfid_uid,
      passcode_hash: config.passcode_hash,
      owner_name: config.owner_name || '',
      ...(config.sta_ssid ? { wifi_ssid: config.sta_ssid, wifi_pass: config.sta_pass || '' } : {}),
      unlock: config.unlock
        ? { id: config.unlock.id, ttl_s: Math.max(0, Math.round((config.unlock.expires - now) / 1000)) }
        : null,
      test: config.test ? { id: config.test.id, target: config.test.target } : null,
    });
  }));

  router.post('/device/events', deviceAuth, asyncRoute(async (req, res) => {
    const events = req.body && Array.isArray(req.body.events) ? req.body.events : [];
    if (events.length > 100 || events.some((event) => !event || typeof event !== 'object' || Array.isArray(event))) {
      return res.status(400).json({ error: 'events must be an array of at most 100 event objects' });
    }
    const now = Date.now();
    const writes = events.map((event) => {
      const id = stableEventId(event);
      const record = eventRecord(event, id, now);
      const path = event.kind === 'sleep' ? 'sleep' : 'events';
      return deviceRef.child(`${path}/${id}`).set(record);
    });
    await Promise.all(writes);
    res.json({ ok: true, accepted: events.length });
  }));

  router.get('/state', owner, asyncRoute(async (req, res) => {
    const [stateSnapshot, config, otpSnapshot] = await Promise.all([
      deviceRef.child('state').get(),
      getConfig(),
      deviceRef.child('meta/otp_last').get(),
    ]);
    const state = stateSnapshot.val() || {};
    const now = Date.now();
    res.json({
      online: !!state.last_seen && now - state.last_seen < 8000,
      last_seen: state.last_seen || null,
      reed: state.door === 'OPEN' ? 'OPEN' : 'LOCKED',
      ir: state.ir ? 'PARCEL PRESENT' : 'NO PARCEL',
      weight_g: state.weight_g ?? 0,
      device_mode: state.mode || null,
      desired_mode: config.mode,
      uno_awake: !!state.uno_awake,
      queued: state.queued || 0,
      reed_updated: state.door_changed || state.last_seen || null,
      otp_summary: otpSnapshot.val() || null,
      otps: state.otps || [],
      rfid_uid: config.rfid_uid,
      owner_name: config.owner_name || '',
      passcode_set: !!config.passcode_hash,
      unlock_pending: !!(config.unlock && now < config.unlock.expires),
      unlock: config.unlock || null,
      user: req.user ? { name: req.user.name, assigned_rfid_uid: config.rfid_uid } : null,
    });
  }));

  router.get('/logs', owner, asyncRoute(async (req, res) => {
    const snapshot = await deviceRef.child('events').orderByChild('timestamp').limitToLast(5000).get();
    res.json(filterLogs(req.query, mapValues(snapshot.val())));
  }));

  router.get('/logs.csv', owner, asyncRoute(async (req, res) => {
    const snapshot = await deviceRef.child('events').orderByChild('timestamp').limitToLast(5000).get();
    const rows = filterLogs(req.query, mapValues(snapshot.val()));
    const quote = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const columns = ['OPENED,CLOSED,WEIGHT (G),IR CONFIRMED,AUTH METHOD,EVENT,OTP,RESULT'];
    rows.forEach((row) => {
      columns.push([
        row.door_opened_at,
        row.door_closed_at || row.timestamp,
        row.weight_grams,
        row.ir_parcel_present == null ? '' : row.ir_parcel_present ? 'YES' : 'NO',
        row.auth_method || row.auth,
        row.event,
        row.otp,
        row.result,
      ].map(quote).join(','));
    });
    res.set({ 'Content-Type': 'text/csv', 'Content-Disposition': 'attachment; filename="parcel-log.csv"' });
    res.send(columns.join('\n'));
  }));

  router.get('/sleep-log', owner, asyncRoute(async (req, res) => {
    const snapshot = await deviceRef.child('sleep').get();
    res.json(mapValues(snapshot.val()).sort((a, b) => Date.parse(b.wake) - Date.parse(a.wake)));
  }));

  router.post('/rfid', owner, asyncRoute(async (req, res) => {
    const uid = String((req.body && (req.body.uid || req.body.assigned_rfid_uid)) || '')
      .replace(/[^0-9a-fA-F]/g, '').toUpperCase();
    if (uid && (uid.length < 8 || uid.length > 20)) {
      return res.status(400).json({ error: 'UID must be 8-20 hex chars' });
    }
    const config = { rfid_uid: uid };
    if (req.body && typeof req.body.name === 'string') config.owner_name = cleanName(req.body.name);
    await deviceRef.child('config').update(config);
    res.json({ ok: true, rfid_uid: uid, owner_name: config.owner_name || '' });
  }));

  router.post('/owner-name', owner, asyncRoute(async (req, res) => {
    const name = cleanName((req.body && req.body.name) || '');
    if (!name) return res.status(400).json({ error: 'name required (max 16 chars)' });
    await deviceRef.child('config/owner_name').set(name);
    res.json({ ok: true, owner_name: name });
  }));

  router.delete('/rfid', owner, asyncRoute(async (req, res) => {
    await deviceRef.child('config/rfid_uid').set('');
    res.json({ ok: true });
  }));

  router.post('/passcode', owner, asyncRoute(async (req, res) => {
    const passcode = String((req.body && req.body.passcode) || '');
    if (!/^\d{6}$/.test(passcode)) return res.status(400).json({ error: 'passcode must be exactly 6 digits' });
    if (!process.env.PASS_SALT) throw new Error('PASS_SALT is required to set the owner passcode');
    await deviceRef.child('config/passcode_hash').set(sha(process.env.PASS_SALT + passcode));
    res.json({ ok: true });
  }));

  router.post('/unlock', owner, asyncRoute(async (req, res) => {
    const id = await nextId('command_seq');
    const unlock = { id, expires: Date.now() + UNLOCK_TTL_MS };
    await deviceRef.child('config/unlock').set(unlock);
    res.json({ ok: true, id, expires_in_s: UNLOCK_TTL_MS / 1000 });
  }));

  router.post('/mode', owner, asyncRoute(async (req, res) => {
    const mode = String((req.body && req.body.mode) || '').toUpperCase();
    if (!['AUTO', 'MAINTENANCE', 'SLEEP'].includes(mode)) {
      return res.status(400).json({ error: 'mode must be AUTO | MAINTENANCE | SLEEP' });
    }
    await deviceRef.child('config/mode').set(mode);
    res.json({ ok: true, mode });
  }));

  router.post('/maintenance/test', owner, asyncRoute(async (req, res) => {
    const target = String((req.body && req.body.target) || '').toUpperCase();
    if (!['SOLENOID', 'BUZZER', 'LCD', 'TARE'].includes(target)) {
      return res.status(400).json({ error: 'bad target' });
    }
    const config = await getConfig();
    if (config.mode !== 'MAINTENANCE') return res.status(409).json({ error: 'switch to MAINTENANCE first' });
    const id = await nextId('command_seq');
    await deviceRef.child('config/test').set({ id, target });
    res.json({ ok: true, id });
  }));

  return router;
};
