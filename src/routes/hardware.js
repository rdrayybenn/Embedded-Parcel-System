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
        rfid_uid, ir_parcel_present, rider_code_used, event_type, timestamp,
        device_id, event_id
    ) VALUES (
        @weight_grams, @door_status, @door_opened_at, @door_closed_at,
        @rfid_uid, @ir_parcel_present, @rider_code_used, @event_type, @timestamp,
        @device_id, @event_id
    )
    ON CONFLICT(device_id, event_id) DO NOTHING
`);

const findLogId = db.prepare(`
    SELECT id FROM parcel_logs WHERE device_id = ? AND event_id = ?
`);

const insertTelemetry = db.prepare(`
    INSERT INTO device_telemetry (
        device_id, weight_grams, door_status, ir_parcel_present,
        recorded_at, received_at, uptime_ms, firmware_version
    ) VALUES (
        @device_id, @weight_grams, @door_status, @ir_parcel_present,
        @recorded_at, @received_at, @uptime_ms, @firmware_version
    )
    ON CONFLICT(device_id) DO UPDATE SET
        weight_grams = excluded.weight_grams,
        door_status = excluded.door_status,
        ir_parcel_present = excluded.ir_parcel_present,
        recorded_at = excluded.recorded_at,
        received_at = excluded.received_at,
        uptime_ms = excluded.uptime_ms,
        firmware_version = excluded.firmware_version
    WHERE excluded.received_at >= device_telemetry.received_at
`);

const markCodeUsed = db.prepare(`
    UPDATE rider_codes
    SET is_used = 1
    WHERE code = ? AND is_used = 0
`);

const writeLog = db.transaction((row) => {
    const info = insertLog.run(row);
    if (info.changes === 0) {
        const existing = findLogId.get(row.device_id, row.event_id);
        return { id: existing.id, duplicate: true };
    }
    if (row.rider_code_used) markCodeUsed.run(row.rider_code_used);
    return { id: idOf(info), duplicate: false };
});

function validDeviceId(value) {
    const deviceId = String(value || process.env.DEVICE_ID || 'parcel-box-1').trim();
    return /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(deviceId) ? deviceId : null;
}

router.post('/log', (req, res) => {
    const body = req.body || {};
    const deviceId = validDeviceId(body.device_id);
    const eventId = body.event_id == null ? null : String(body.event_id).trim();
    if (!deviceId) return res.status(400).json({ error: 'device_id must be 1-64 letters, digits, dots, underscores, or hyphens' });
    if (eventId !== null && !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(eventId)) {
        return res.status(400).json({ error: 'event_id must be 1-96 letters, digits, dots, underscores, colons, or hyphens' });
    }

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
        device_id: deviceId,
        event_id: eventId,
    };

    const result = writeLog(row);
    if (!result.duplicate) console.log(`hardware log #${result.id} ${eventType}`);
    return res.status(result.duplicate ? 200 : 201).json({
        id: result.id,
        ok: true,
        duplicate: result.duplicate,
    });
});

router.post('/telemetry', (req, res) => {
    const body = req.body || {};
    const deviceId = validDeviceId(body.device_id);
    if (!deviceId) return res.status(400).json({ error: 'device_id must be 1-64 letters, digits, dots, underscores, or hyphens' });

    if (body.weight_grams == null || body.weight_grams === '') {
        return res.status(400).json({ error: 'weight_grams is required' });
    }
    const weight = Number(body.weight_grams);
    if (!Number.isFinite(weight) || weight < -2000 || weight > 100000) {
        return res.status(400).json({ error: 'weight_grams must be a number from -2000 to 100000' });
    }
    const door = parseDoor(body.door_status);
    if (door == null) return res.status(400).json({ error: "door_status must be 'OPEN' or 'CLOSED'" });
    const ir = parseBool(body.ir_parcel_present);
    if (ir == null) return res.status(400).json({ error: 'ir_parcel_present must be true or false' });

    const recordedAt = parseTime(body.timestamp);
    if (recordedAt === undefined) return res.status(400).json({ error: 'timestamp must be an ISO date or unix time' });

    let uptime = null;
    if (body.uptime_ms != null) {
        uptime = Number(body.uptime_ms);
        if (!Number.isSafeInteger(uptime) || uptime < 0) {
            return res.status(400).json({ error: 'uptime_ms must be a non-negative integer' });
        }
    }

    let firmwareVersion = null;
    if (body.firmware_version != null && body.firmware_version !== '') {
        firmwareVersion = String(body.firmware_version).trim();
        if (firmwareVersion.length > 32) {
            return res.status(400).json({ error: 'firmware_version must be at most 32 characters' });
        }
    }

    const receivedAt = nowIso();
    insertTelemetry.run({
        device_id: deviceId,
        weight_grams: weight,
        door_status: door,
        ir_parcel_present: ir ? 1 : 0,
        recorded_at: recordedAt || receivedAt,
        received_at: receivedAt,
        uptime_ms: uptime,
        firmware_version: firmwareVersion,
    });
    return res.status(202).json({ ok: true, device_id: deviceId, received_at: receivedAt });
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

router.post('/commands/:id/result', (req, res) => {
    const commandId = Number(req.params.id);
    if (!Number.isSafeInteger(commandId) || commandId < 1) {
        return res.status(400).json({ error: 'Command id must be a positive integer' });
    }

    const outcome = String(req.body?.outcome || '').trim().toUpperCase();
    if (!['EXECUTED', 'FAILED'].includes(outcome)) {
        return res.status(400).json({ error: "outcome must be 'EXECUTED' or 'FAILED'" });
    }
    const detail = req.body?.detail == null ? null : String(req.body.detail).trim();
    if (detail != null && detail.length > 200) {
        return res.status(400).json({ error: 'detail must be at most 200 characters' });
    }

    expireUnlocks(db);
    const command = db.prepare(`
        SELECT id, status FROM device_commands WHERE id = ?
    `).get(commandId);
    if (!command) return res.status(404).json({ error: 'Command not found' });

    const existing = db.prepare(`
        SELECT outcome, detail, reported_at
        FROM device_command_results WHERE command_id = ?
    `).get(commandId);
    if (existing) {
        if (existing.outcome !== outcome || existing.detail !== detail) {
            return res.status(409).json({ error: 'A different result was already recorded for this command' });
        }
        return res.json({ ok: true, duplicate: true, command_id: commandId, outcome: existing.outcome });
    }
    if (command.status !== 'DELIVERED') {
        return res.status(409).json({ error: 'Command has not been delivered or has expired' });
    }

    db.prepare(`
        INSERT INTO device_command_results (command_id, outcome, detail, reported_at)
        VALUES (?, ?, ?, ?)
    `).run(commandId, outcome, detail, nowIso());
    return res.status(201).json({ ok: true, duplicate: false, command_id: commandId, outcome });
});

module.exports = router;
