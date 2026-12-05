const express = require('express');
const db = require('../db');
const { requireOwner } = require('../middleware');
const { EVENT_TYPES, UNLOCK_TTL_MS, asyncHandler, normalizeUid, parseTime, publicUser } = require('../util');
const { deviceRef, getConfig, nextId } = require('../../parcel_box/backend/firebase-store');

const router = express.Router();
router.use(requireOwner);

const configuredStaleMs = Number(process.env.DEVICE_STALE_AFTER_MS || 30000);
const DEVICE_STALE_AFTER_MS = Number.isFinite(configuredStaleMs) && configuredStaleMs >= 5000
    ? configuredStaleMs
    : 30000;

function csvCell(value) {
    const text = value == null ? '' : String(value);
    if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
}

function eventRows(value) {
    return Object.values(value || {});
}

function filterRows(query, rows) {
    const eventType = String(query.event_type || '').trim().toUpperCase();
    if (eventType && !EVENT_TYPES.includes(eventType)) return { error: 'Unknown event type' };

    const from = query.from ? parseTime(query.from) : null;
    const to = query.to ? parseTime(query.to) : null;
    if (from === undefined || to === undefined) return { error: 'Invalid date filter' };

    const search = String(query.q || '').trim().toLowerCase();
    return {
        rows: rows
            .filter((row) => {
                const timestamp = Date.parse(row.timestamp || '');
                return (!eventType || row.event_type === eventType)
                    && (!from || timestamp >= Date.parse(from))
                    && (!to || timestamp <= Date.parse(to))
                    && (!search || JSON.stringify(row).toLowerCase().includes(search));
            })
            .sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0)),
    };
}

function otpSummary(state, lastOtp) {
    const otps = Array.isArray(state.otps) ? state.otps : [];
    const active = otps.find((otp) => otp.status === 'ACTIVE');
    const latest = active || lastOtp || otps[otps.length - 1];
    if (!latest) return null;

    const remaining = Number(latest.remaining_s);
    const expiresAt = latest.status === 'ACTIVE' && Number.isFinite(remaining)
        ? new Date(Number(state.last_seen || Date.now()) + remaining * 1000).toISOString()
        : null;
    const generatedAt = latest.ts
        ? new Date(latest.ts).toISOString()
        : lastOtp?.ts
            ? new Date(lastOtp.ts).toISOString()
            : null;

    return {
        code: latest.code,
        is_used: latest.status === 'USED',
        generated_at: generatedAt,
        expires_at: expiresAt,
        active: latest.status === 'ACTIVE' && remaining > 0,
    };
}

async function boxState(req, events) {
    const [stateSnapshot, config, otpSnapshot] = await Promise.all([
        deviceRef.child('state').get(),
        getConfig(),
        deviceRef.child('meta/otp_last').get(),
    ]);
    const current = stateSnapshot.val() || {};
    const now = Date.now();
    const latestEvent = events[0] || null;
    const lastSeen = Number(current.last_seen) || null;
    const online = !!lastSeen && now - lastSeen <= DEVICE_STALE_AFTER_MS;
    const doorStatus = current.door === 'OPEN' ? 'OPEN' : current.door === 'LOCKED' ? 'CLOSED' : null;
    const parcelPresent = typeof current.ir === 'boolean' ? current.ir : null;
    const weightValid = typeof current.weight_valid === 'boolean'
        ? current.weight_valid
        : current.weight_g != null;
    const lastUnlock = config.last_unlock || null;
    const unlockResult = String(lastUnlock?.result || '').toUpperCase();
    const remoteStatus = unlockResult === 'OK' ? 'EXECUTED'
        : unlockResult === 'EXPIRED' ? 'EXPIRED'
            : unlockResult ? 'FAILED' : null;
    const unlockExpired = config.unlock && now >= config.unlock.expires;

    const cards = db.prepare(`
        SELECT id, name, assigned_rfid_uid
        FROM users
        WHERE assigned_rfid_uid IS NOT NULL AND assigned_rfid_uid != ''
        ORDER BY id ASC
    `).all();

    return {
        state: {
            door_status: doorStatus,
            lock_label: doorStatus === 'OPEN' ? 'Unlocked' : doorStatus === 'CLOSED' ? 'Locked' : 'Unknown',
            ir_parcel_present: parcelPresent,
            parcel_label: parcelPresent == null ? 'Unknown' : parcelPresent ? 'Parcel present' : 'Empty',
            weight_grams: weightValid ? current.weight_g ?? null : null,
            weight_valid: weightValid,
            updated_at: lastSeen ? new Date(lastSeen).toISOString() : null,
            last_event: latestEvent?.event_type || null,
        },
        device: {
            id: process.env.DEVICE_ID || 'parcel-box-1',
            online,
            last_seen: lastSeen ? new Date(lastSeen).toISOString() : null,
            firmware_version: null,
            mode: config.mode,
            stale_after_ms: DEVICE_STALE_AFTER_MS,
        },
        maintenance_test: config.last_test || null,
        rider_otp: otpSummary(current, otpSnapshot.val()),
        rfid_cards: cards,
        pending_unlock: config.unlock && now < config.unlock.expires ? {
            id: config.unlock.id,
            status: 'QUEUED',
            created_at: new Date(config.unlock.expires - UNLOCK_TTL_MS).toISOString(),
            expires_at: new Date(config.unlock.expires).toISOString(),
        } : null,
        remote_unlock: lastUnlock
            ? {
                id: lastUnlock.id,
                status: remoteStatus,
                detail: lastUnlock.result || null,
                created_at: lastUnlock.created_at ? new Date(lastUnlock.created_at).toISOString() : null,
                reported_at: lastUnlock.reported_at ? new Date(lastUnlock.reported_at).toISOString() : null,
            }
            : unlockExpired
                ? {
                    id: config.unlock.id,
                    status: 'EXPIRED',
                    created_at: new Date(config.unlock.created_at || config.unlock.expires - UNLOCK_TTL_MS).toISOString(),
                    reported_at: null,
                }
                : null,
        user: publicUser(req.user),
    };
}

router.get('/logs', asyncHandler(async (req, res) => {
    const [eventSnapshot, sleepSnapshot] = await Promise.all([
        deviceRef.child('events').orderByChild('timestamp').limitToLast(5000).get(),
        deviceRef.child('sleep').get(),
    ]);
    const allEvents = eventRows(eventSnapshot.val()).sort((a, b) => Date.parse(b.timestamp || 0) - Date.parse(a.timestamp || 0));
    const filtered = filterRows(req.query, allEvents);
    if (filtered.error) return res.status(400).json({ error: filtered.error });

    if (String(req.query.format || 'json').toLowerCase() === 'csv') {
        const header = [
            'timestamp', 'door_opened_at', 'door_closed_at', 'weight_grams',
            'ir_parcel_present', 'auth_method', 'event_type', 'door_status',
            'rfid_uid', 'rider_code_used',
        ];
        const lines = [header.join(',')];
        filtered.rows.slice(0, 5000).forEach((row) => {
            lines.push(header.map((key) => csvCell(row[key])).join(','));
        });
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="confidential-box-logs.csv"');
        return res.send(lines.join('\r\n'));
    }

    if (String(req.query.format || '').toLowerCase() === 'all') {
        return res.json({ logs: filtered.rows.slice(0, 5000) });
    }

    const page = Math.max(1, Number.parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 25));
    const total = filtered.rows.length;
    const [state, sleepLogs] = await Promise.all([
        boxState(req, allEvents),
        Promise.resolve(eventRows(sleepSnapshot.val())),
    ]);
    return res.json({
        logs: filtered.rows.slice((page - 1) * limit, page * limit),
        pagination: {
            page,
            limit,
            total,
            pages: Math.max(1, Math.ceil(total / limit)),
        },
        ...state,
        sleep_logs: sleepLogs,
    });
}));

router.post('/rfid', asyncHandler(async (req, res) => {
    const parsed = normalizeUid(req.body?.assigned_rfid_uid ?? req.body?.rfid_uid ?? '');
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    if (!parsed.uid) return res.status(400).json({ error: 'The owner RFID cannot be cleared; replace it with a new UID instead' });

    const taken = db.prepare(`
        SELECT id FROM users WHERE assigned_rfid_uid = ? AND id != ?
    `).get(parsed.uid, req.user.id);
    if (taken) return res.status(409).json({ error: 'That RFID card is already registered to another account' });

    const previousUid = req.user.assigned_rfid_uid;
    db.prepare('UPDATE users SET assigned_rfid_uid = ? WHERE id = ?').run(parsed.uid, req.user.id);
    try {
        await deviceRef.child('config').update({
            rfid_uid: parsed.uid,
            owner_name: String(req.user.name || '').slice(0, 16),
        });
    } catch (error) {
        db.prepare('UPDATE users SET assigned_rfid_uid = ? WHERE id = ?').run(previousUid, req.user.id);
        throw error;
    }

    const user = db.prepare(`
        SELECT id, name, email, assigned_rfid_uid, created_at FROM users WHERE id = ?
    `).get(req.user.id);
    return res.json({ user: publicUser(user) });
}));

router.get('/preferences/wifi', asyncHandler(async (req, res) => {
    const config = await getConfig();
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ sta_ssid: config.sta_ssid || '' });
}));

router.post('/preferences/wifi', asyncHandler(async (req, res) => {
    const ssid = req.body?.sta_ssid;
    const password = req.body?.sta_pass;
    const ssidBytes = typeof ssid === 'string' ? Buffer.byteLength(ssid, 'utf8') : 0;
    const passwordBytes = typeof password === 'string' ? Buffer.byteLength(password, 'utf8') : -1;
    if (typeof ssid !== 'string' || ssidBytes < 1 || ssidBytes > 32 || /[\u0000-\u001f\u007f]/.test(ssid)) {
        return res.status(400).json({ error: 'STA_SSID must be 1-32 bytes and contain no control characters' });
    }
    if (typeof password !== 'string' || /[\u0000-\u001f\u007f]/.test(password)
        || (passwordBytes !== 0 && (passwordBytes < 8 || passwordBytes > 64))
        || (passwordBytes === 64 && !/^[0-9a-fA-F]{64}$/.test(password))) {
        return res.status(400).json({ error: 'STA_PASS must be empty for an open network, 8-63 characters, or a 64-character hexadecimal key' });
    }

    await deviceRef.child('config').update({ sta_ssid: ssid, sta_pass: password });
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ ok: true, message: 'Saved. The ESP32 will apply these settings on its next sync and may briefly disconnect.' });
}));

router.post('/remote-unlock', asyncHandler(async (req, res) => {
    const now = Date.now();
    const id = await nextId('command_seq');
    const proposed = {
        id,
        created_at: now,
        expires: now + UNLOCK_TTL_MS,
    };
    const result = await deviceRef.child('config/unlock').transaction((current) => {
        if (current && Number(current.expires) > now) return current;
        return proposed;
    });
    if (!result.committed) throw new Error('Could not queue remote unlock');

    const unlock = result.snapshot.val();
    const alreadyQueued = unlock.id !== id;
    return res.status(alreadyQueued ? 200 : 201).json({
        id: unlock.id,
        command: 'UNLOCK',
        status: 'PENDING',
        created_at: new Date(unlock.created_at).toISOString(),
        expires_at: new Date(unlock.expires).toISOString(),
        already_queued: alreadyQueued,
    });
}));

module.exports = router;
