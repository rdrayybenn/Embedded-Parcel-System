const EVENT_TYPES = ['DEPOSIT', 'RETRIEVAL', 'DOOR_EVENT', 'INTRUSION_ALERT'];
const UNLOCK_TTL_MS = 2 * 60 * 1000;

function nowIso() {
    return new Date().toISOString();
}

function asyncHandler(fn) {
    return (req, res, next) => {
        Promise.resolve(fn(req, res, next)).catch(next);
    };
}

function idOf(info) {
    const value = info.lastInsertRowid;
    return typeof value === 'bigint' ? Number(value) : value;
}

function parseTime(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'number' || /^\d+$/.test(String(value).trim())) {
        const n = Number(value);
        if (!Number.isFinite(n)) return undefined;
        const ms = n < 1e12 ? n * 1000 : n;
        const date = new Date(ms);
        return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
    }
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function parseBool(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'boolean') return value;
    if (value === 1 || value === '1' || value === 'true' || value === 'TRUE' || value === 'yes') return true;
    if (value === 0 || value === '0' || value === 'false' || value === 'FALSE' || value === 'no') return false;
    return undefined;
}

function parseDoor(value) {
    if (value == null || value === '') return null;
    const door = String(value).trim().toUpperCase();
    if (door === 'OPEN' || door === 'CLOSED') return door;
    return undefined;
}

function normalizeCode(value) {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 999999) {
        return String(value).padStart(6, '0');
    }
    const text = String(value ?? '').trim();
    if (/^\d{1,6}$/.test(text)) return text.padStart(6, '0');
    return text.toUpperCase();
}

function normalizeUid(value) {
    if (value == null || String(value).trim() === '') return { uid: null };
    const compact = String(value).trim().toUpperCase().replace(/[\s:-]/g, '');
    if (!/^[0-9A-F]{4,20}$/.test(compact)) {
        return { error: 'RFID UID must be 4–20 hexadecimal characters' };
    }
    return { uid: compact };
}

function loggedUid(value) {
    if (value == null || String(value).trim() === '') return null;
    const compact = String(value).trim().toUpperCase().replace(/[\s:-]/g, '');
    if (/^[0-9A-F]{4,32}$/.test(compact)) return compact;
    return String(value).trim().slice(0, 40);
}

function field(body, ...keys) {
    for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(body, key) && body[key] !== undefined && body[key] !== '') {
            return body[key];
        }
    }
    return undefined;
}

function authMethod(row) {
    const parts = [];
    if (row.rider_code_used) parts.push(`Rider code ${row.rider_code_used}`);
    if (row.rfid_uid) parts.push(`Owner RFID ${row.rfid_uid}`);
    if (parts.length) return parts.join(' · ');
    return row.event_type === 'INTRUSION_ALERT' ? 'Unverified' : '';
}

function presentLog(row) {
    return {
        id: row.id,
        weight_grams: row.weight_grams,
        door_status: row.door_status,
        door_opened_at: row.door_opened_at,
        door_closed_at: row.door_closed_at,
        rfid_uid: row.rfid_uid,
        ir_parcel_present: row.ir_parcel_present == null ? null : Boolean(row.ir_parcel_present),
        rider_code_used: row.rider_code_used,
        event_type: row.event_type,
        timestamp: row.timestamp,
        auth_method: authMethod(row),
    };
}

function publicUser(user) {
    return {
        id: user.id,
        name: user.name,
        email: user.email,
        assigned_rfid_uid: user.assigned_rfid_uid,
        created_at: user.created_at,
    };
}

function registrationOpen(db) {
    const completed = db.prepare(`
        SELECT value FROM app_settings WHERE key = 'owner_setup_completed'
    `).get();
    const owner = db.prepare(`
        SELECT id FROM users
        WHERE assigned_rfid_uid IS NOT NULL AND assigned_rfid_uid != ''
        LIMIT 1
    `).get();
    if (owner) {
        db.prepare(`
            INSERT OR IGNORE INTO app_settings (key, value) VALUES ('owner_setup_completed', ?)
        `).run(String(owner.id));
        return false;
    }
    return !completed && Boolean(process.env.OWNER_SETUP_TOKEN);
}

function likePattern(value) {
    return `%${String(value).replace(/[\\%_]/g, '\\$&')}%`;
}

function expireUnlocks(db) {
    const cutoff = new Date(Date.now() - UNLOCK_TTL_MS).toISOString();
    db.prepare(`
        UPDATE device_commands
        SET status = 'EXPIRED', resolved_at = @now
        WHERE status IN ('PENDING', 'DELIVERED')
            AND created_at < @cutoff
            AND NOT EXISTS (
                SELECT 1 FROM device_command_results
                WHERE command_id = device_commands.id
            )
    `).run({ now: nowIso(), cutoff });
}

module.exports = {
    EVENT_TYPES,
    UNLOCK_TTL_MS,
    nowIso,
    asyncHandler,
    idOf,
    parseTime,
    parseBool,
    parseDoor,
    normalizeCode,
    normalizeUid,
    loggedUid,
    field,
    authMethod,
    presentLog,
    publicUser,
    registrationOpen,
    likePattern,
    expireUnlocks,
};
