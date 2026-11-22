const express = require('express');
const db = require('../db');
const { optionalUser, requireUser } = require('../middleware');
const {
    EVENT_TYPES,
    UNLOCK_TTL_MS,
    expireUnlocks,
    idOf,
    likePattern,
    normalizeUid,
    nowIso,
    parseTime,
    presentLog,
    publicUser,
} = require('../util');

const router = express.Router();
router.use(optionalUser);

function buildFilter(query) {
    const where = [];
    const params = {};
    const eventType = String(query.event_type || '').trim().toUpperCase();
    if (eventType) {
        if (!EVENT_TYPES.includes(eventType)) return { error: 'Unknown event type' };
        where.push('event_type = @eventType');
        params.eventType = eventType;
    }

    if (query.from) {
        const from = parseTime(query.from);
        if (!from) return { error: 'Invalid from date' };
        where.push('timestamp >= @from');
        params.from = from;
    }
    if (query.to) {
        const to = parseTime(query.to);
        if (!to) return { error: 'Invalid to date' };
        where.push('timestamp <= @to');
        params.to = to;
    }

    const q = String(query.q || '').trim();
    if (q) {
        where.push(`(
            IFNULL(rfid_uid, '') LIKE @q ESCAPE '\\'
            OR IFNULL(rider_code_used, '') LIKE @q ESCAPE '\\'
            OR event_type LIKE @q ESCAPE '\\'
            OR IFNULL(door_status, '') LIKE @q ESCAPE '\\'
        )`);
        params.q = likePattern(q);
    }

    return {
        clause: where.length ? `WHERE ${where.join(' AND ')}` : '',
        params,
    };
}

function boxState() {
    expireUnlocks(db);
    const latest = db.prepare(`
        SELECT * FROM parcel_logs ORDER BY timestamp DESC, id DESC LIMIT 1
    `).get();
    const activeCode = db.prepare(`
        SELECT * FROM rider_codes
        WHERE is_used = 0 AND expires_at > ?
        ORDER BY id DESC
        LIMIT 1
    `).get(nowIso());
    const latestCode = activeCode || db.prepare(`
        SELECT * FROM rider_codes ORDER BY id DESC LIMIT 1
    `).get();
    const pending = db.prepare(`
        SELECT id, created_at FROM device_commands
        WHERE command = 'UNLOCK' AND status = 'PENDING'
        ORDER BY id DESC
        LIMIT 1
    `).get();
    const cards = db.prepare(`
        SELECT id, name, assigned_rfid_uid
        FROM users
        WHERE assigned_rfid_uid IS NOT NULL AND assigned_rfid_uid != ''
        ORDER BY id ASC
    `).all();

    let lockLabel = 'Unknown';
    if (latest?.door_status === 'OPEN') lockLabel = 'Unlocked';
    if (latest?.door_status === 'CLOSED') lockLabel = 'Locked';

    let parcelLabel = 'Unknown';
    if (latest && latest.ir_parcel_present === 1) parcelLabel = 'Parcel present';
    if (latest && latest.ir_parcel_present === 0) parcelLabel = 'Empty';

    return {
        state: {
            door_status: latest?.door_status || null,
            lock_label: lockLabel,
            ir_parcel_present: latest && latest.ir_parcel_present != null ? Boolean(latest.ir_parcel_present) : null,
            parcel_label: parcelLabel,
            weight_grams: latest ? latest.weight_grams : null,
            updated_at: latest?.timestamp || null,
            last_event: latest ? latest.event_type : null,
        },
        rider_otp: latestCode ? {
            code: latestCode.code,
            is_used: Boolean(latestCode.is_used),
            generated_at: latestCode.generated_at,
            expires_at: latestCode.expires_at,
            active: Boolean(activeCode),
        } : null,
        rfid_cards: cards,
        pending_unlock: pending ? {
            id: pending.id,
            created_at: pending.created_at,
            expires_at: new Date(new Date(pending.created_at).getTime() + UNLOCK_TTL_MS).toISOString(),
        } : null,
    };
}

function csvCell(value) {
    const text = value == null ? '' : String(value);
    if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
}

router.get('/logs', (req, res) => {
    const filter = buildFilter(req.query);
    if (filter.error) return res.status(400).json({ error: filter.error });

    const format = String(req.query.format || 'json').toLowerCase();
    if (format === 'csv') {
        const rows = db.prepare(`
            SELECT * FROM parcel_logs
            ${filter.clause}
            ORDER BY timestamp DESC, id DESC
            LIMIT 5000
        `).all(filter.params).map(presentLog);
        const header = [
            'timestamp', 'door_opened_at', 'door_closed_at', 'weight_grams',
            'ir_parcel_present', 'auth_method', 'event_type', 'door_status',
            'rfid_uid', 'rider_code_used',
        ];
        const lines = [header.join(',')];
        rows.forEach((row) => {
            lines.push(header.map((key) => csvCell(row[key])).join(','));
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="confidential-box-logs.csv"');
        return res.send(lines.join('\r\n'));
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const total = db.prepare(`SELECT COUNT(*) AS count FROM parcel_logs ${filter.clause}`).get(filter.params).count;
    const rows = db.prepare(`
        SELECT * FROM parcel_logs
        ${filter.clause}
        ORDER BY timestamp DESC, id DESC
        LIMIT @limit OFFSET @offset
    `).all({ ...filter.params, limit, offset: (page - 1) * limit }).map(presentLog);

    return res.json({
        logs: rows,
        pagination: {
            page,
            limit,
            total,
            pages: Math.max(1, Math.ceil(total / limit)),
        },
        ...boxState(),
        user: req.user ? publicUser(req.user) : null,
    });
});

router.post('/rfid', requireUser, (req, res) => {
    const parsed = normalizeUid(req.body?.assigned_rfid_uid ?? req.body?.rfid_uid ?? '');
    if (parsed.error) return res.status(400).json({ error: parsed.error });

    if (parsed.uid) {
        const taken = db.prepare(`
            SELECT id FROM users WHERE assigned_rfid_uid = ? AND id != ?
        `).get(parsed.uid, req.user.id);
        if (taken) return res.status(409).json({ error: 'That RFID card is already registered to another account' });
    }

    db.prepare('UPDATE users SET assigned_rfid_uid = ? WHERE id = ?').run(parsed.uid, req.user.id);
    const user = db.prepare(`
        SELECT id, name, email, assigned_rfid_uid, created_at FROM users WHERE id = ?
    `).get(req.user.id);
    return res.json({ user: publicUser(user) });
});

router.post('/remote-unlock', requireUser, (req, res) => {
    expireUnlocks(db);
    const existing = db.prepare(`
        SELECT id, command, status, created_at
        FROM device_commands
        WHERE command = 'UNLOCK' AND status = 'PENDING'
        ORDER BY id DESC
        LIMIT 1
    `).get();
    if (existing) {
        return res.json({
            id: existing.id,
            command: existing.command,
            status: existing.status,
            created_at: existing.created_at,
            expires_at: new Date(new Date(existing.created_at).getTime() + UNLOCK_TTL_MS).toISOString(),
            already_queued: true,
        });
    }

    const createdAt = nowIso();
    const info = db.prepare(`
        INSERT INTO device_commands (command, status, created_by, created_at)
        VALUES ('UNLOCK', 'PENDING', ?, ?)
    `).run(req.user.id, createdAt);
    return res.status(201).json({
        id: idOf(info),
        command: 'UNLOCK',
        status: 'PENDING',
        created_at: createdAt,
        expires_at: new Date(Date.now() + UNLOCK_TTL_MS).toISOString(),
        already_queued: false,
    });
});

module.exports = router;
