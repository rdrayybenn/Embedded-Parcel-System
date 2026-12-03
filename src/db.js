const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const root = path.join(__dirname, '..');

function databasePath() {
    const configured = process.env.DATABASE_PATH || './data/confidential-box.db';
    return path.isAbsolute(configured) ? configured : path.join(root, configured);
}

function openDatabase() {
    const file = databasePath();
    fs.mkdirSync(path.dirname(file), { recursive: true });

    const db = new Database(file);
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    db.pragma('busy_timeout = 3000');

    db.exec(`
        CREATE TABLE IF NOT EXISTS users (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            email TEXT NOT NULL UNIQUE,
            password_hash TEXT NOT NULL,
            assigned_rfid_uid TEXT,
            created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
        );

        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS parcel_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            weight_grams REAL,
            door_status TEXT CHECK (door_status IN ('OPEN', 'CLOSED') OR door_status IS NULL),
            door_opened_at TEXT,
            door_closed_at TEXT,
            rfid_uid TEXT,
            ir_parcel_present INTEGER CHECK (ir_parcel_present IN (0, 1) OR ir_parcel_present IS NULL),
            rider_code_used TEXT,
            event_type TEXT NOT NULL CHECK (event_type IN ('DEPOSIT', 'RETRIEVAL', 'DOOR_EVENT', 'INTRUSION_ALERT')),
            timestamp TEXT NOT NULL,
            device_id TEXT NOT NULL DEFAULT 'parcel-box-1',
            event_id TEXT
        );

        CREATE INDEX IF NOT EXISTS idx_parcel_logs_timestamp ON parcel_logs (timestamp DESC, id DESC);

        CREATE TABLE IF NOT EXISTS device_telemetry (
            device_id TEXT PRIMARY KEY,
            weight_grams REAL NOT NULL,
            door_status TEXT NOT NULL CHECK (door_status IN ('OPEN', 'CLOSED')),
            ir_parcel_present INTEGER NOT NULL CHECK (ir_parcel_present IN (0, 1)),
            recorded_at TEXT NOT NULL,
            received_at TEXT NOT NULL,
            uptime_ms INTEGER,
            firmware_version TEXT
        );

        CREATE TABLE IF NOT EXISTS rider_codes (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            code TEXT NOT NULL,
            is_used INTEGER NOT NULL DEFAULT 0 CHECK (is_used IN (0, 1)),
            generated_at TEXT NOT NULL,
            expires_at TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_rider_codes_lookup ON rider_codes (code, id DESC);

        CREATE TABLE IF NOT EXISTS device_commands (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            command TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'DELIVERED', 'EXPIRED')),
            created_by INTEGER,
            created_at TEXT NOT NULL,
            resolved_at TEXT,
            FOREIGN KEY (created_by) REFERENCES users (id)
        );

        CREATE INDEX IF NOT EXISTS idx_device_commands_pending ON device_commands (status, id);

        CREATE TABLE IF NOT EXISTS device_command_results (
            command_id INTEGER PRIMARY KEY,
            outcome TEXT NOT NULL CHECK (outcome IN ('EXECUTED', 'FAILED')),
            detail TEXT,
            reported_at TEXT NOT NULL,
            FOREIGN KEY (command_id) REFERENCES device_commands (id)
        );
    `);

    const ensureColumn = (table, column, definition) => {
        const columns = db.pragma(`table_info(${table})`);
        if (!columns.some((entry) => entry.name === column)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
        }
    };

    ensureColumn('parcel_logs', 'device_id', "TEXT NOT NULL DEFAULT 'parcel-box-1'");
    ensureColumn('parcel_logs', 'event_id', 'TEXT');
    db.exec(`
        CREATE UNIQUE INDEX IF NOT EXISTS idx_parcel_logs_device_event
        ON parcel_logs (device_id, event_id);
    `);

    return db;
}

const db = openDatabase();

module.exports = db;
