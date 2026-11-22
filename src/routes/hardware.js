const express = require('express');
const db = require('../db');
const { requireApiKey } = require('../middleware');
const {
    EVENT_TYPES,
    expireUnlocks,
    field,
    idOf,
    loggedUid,
    normalizeCode,
    nowIso,
    parseBool,
    parseDoor,
    parseTime,
} = require('../util');

const router = express.Router();
router.use(requireApiKey);

const insertLog = db.prepare(`
    INSERT INTO parcel_logs (
        weight_grams, door_status, door_opened_at, door_closed_at,
        rfid_uid, ir_parcel_present, rider_code_used, event_type, timestamp
    ) VALUES (
        @weight_grams, @door_status, @door_opened_at, @door_closed_at,
        @rfid_uid, @ir_parcel_present, @rider_code_used, @event_type, @timestamp
    )
`);

const markCodeUsed = db.prepare(`
    UPDATE rider_codes
    SET is_used = 1
    WHERE code = ? AND is_used = 0
`);

const writeLog = db.transaction((row) => {
    const info = insertLog.run(row);
    if (row.rider_code_used) markCodeUsed.run(row.rider_code_used);
    return idOf(info);
});

router.post('/log', (req, res) => {
    const body = req.body || {};
    const eventType = String(field(body, 'event_type', 'event') || '').trim().toUpperCase();
    if (!EVENT_TYPES.includes(eventType)) {
        return res.status(400).json({
            error: 'event_type must be DEPOSIT, RETRIEVAL, DOOR_EVENT, or INTRUSION_ALERT',
        });
    }

    const weightRaw = field(body, 'weight_grams', 'weight');
    let weight = null;
    if (weightRaw !== undefined) {
        weight = Number(weightRaw);
        if (!Number.isFinite(weight) || weight < -2000 || weight > 100000) {
            return res.status(400).json({ error: 'weight_grams must be a number from -2000 to 100000' });
        }
    }

    const door = parseDoor(field(body, 'door_status', 'door'));
    if (door === undefined) {
        return res.status(400).json({ error: "door_status must be 'OPEN' or 'CLOSED'" });
    }

    const ir = parseBool(field(body, 'ir_parcel_present', 'ir', 'parcel_present'));
    if (ir === undefined) {
        return res.status(400).json({ error: 'ir_parcel_present must be true or false' });
    }

    const opened = parseTime(field(body, 'door_opened_at', 'opened_at'));
    const closed = parseTime(field(body, 'door_closed_at', 'closed_at'));
    const stamped = parseTime(field(body, 'timestamp', 'time'));
    if (opened === undefined || closed === undefined || stamped === undefined) {
        return res.status(400).json({ error: 'Timestamps must be ISO dates or unix time' });
    }

    let riderCode = field(body, 'rider_code_used', 'rider_code', 'otp');
    if (riderCode == null || riderCode === '') {
        riderCode = null;
    } else {
        riderCode = normalizeCode(riderCode);
        if (!/^[A-Z0-9]{6}$/.test(riderCode)) {
            return res.status(400).json({ error: 'rider_code_used must be 6 letters or digits' });
        }
    }

    const row = {
        weight_grams: weight,
        door_status: door,
        door_opened_at: opened,
        door_closed_at: closed,
        rfid_uid: loggedUid(field(body, 'rfid_uid', 'rfid', 'uid')),
        ir_parcel_present: ir == null ? null : (ir ? 1 : 0),
        rider_code_used: riderCode,
        event_type: eventType,
        timestamp: stamped || nowIso(),
    };

    const id = writeLog(row);
    console.log(`hardware log #${id} ${eventType}`);
    return res.status(201).json({ id, ok: true });
});

router.post('/rider-code', (req, res) => {
    const action = String(req.body?.action || 'generate').trim().toLowerCase();
    const code = normalizeCode(req.body?.code);
    if (!/^[A-Z0-9]{6}$/.test(code)) {
        return res.status(400).json({ error: 'Code must be 6 letters or digits' });
    }

    if (action === 'generate') {
        const ttl = Number(req.body?.ttl_seconds);
        const seconds = Number.isFinite(ttl) ? Math.min(Math.max(ttl, 30), 3600) : 300;
        const generatedAt = nowIso();
        const expiresAt = new Date(Date.now() + seconds * 1000).toISOString();
        const info = db.prepare(`
            INSERT INTO rider_codes (code, is_used, generated_at, expires_at)
            VALUES (?, 0, ?, ?)
        `).run(code, generatedAt, expiresAt);
        return res.status(201).json({
            id: idOf(info),
            code,
            is_used: false,
            generated_at: generatedAt,
            expires_at: expiresAt,
        });
    }

    if (action === 'consume' || action === 'verify') {
        const row = db.prepare(`
            SELECT * FROM rider_codes WHERE code = ? ORDER BY id DESC LIMIT 1
        `).get(code);
        if (!row) return res.status(404).json({ error: 'Code not found' });
        if (row.is_used) return res.status(409).json({ error: 'Code already used' });
        if (row.expires_at <= nowIso()) return res.status(410).json({ error: 'Code expired' });
        db.prepare('UPDATE rider_codes SET is_used = 1 WHERE id = ?').run(row.id);
        return res.json({ id: row.id, code: row.code, is_used: true, verified: true });
    }

    return res.status(400).json({ error: "action must be 'generate' or 'consume'" });
});

router.get('/commands', (req, res) => {
    expireUnlocks(db);
    const claim = db.transaction(() => {
        const pending = db.prepare(`
            SELECT id, command, created_at
            FROM device_commands
            WHERE status = 'PENDING'
            ORDER BY id ASC
            LIMIT 5
        `).all();
        const stamp = nowIso();
        const mark = db.prepare(`
            UPDATE device_commands
            SET status = 'DELIVERED', resolved_at = ?
            WHERE id = ? AND status = 'PENDING'
        `);
        pending.forEach((command) => mark.run(stamp, command.id));
        return pending;
    });

    const cards = db.prepare(`
        SELECT assigned_rfid_uid
        FROM users
        WHERE assigned_rfid_uid IS NOT NULL AND assigned_rfid_uid != ''
        ORDER BY id ASC
    `).all().map((row) => row.assigned_rfid_uid);

    return res.json({
        commands: claim(),
        authorized_rfid_uids: cards,
    });
});

module.exports = router;
