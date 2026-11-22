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
            timestamp TEXT NOT NULL
        );

        CREATE INDEX IF NOT EXISTS idx_parcel_logs_timestamp ON parcel_logs (timestamp DESC, id DESC);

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
    `);

    return db;
}

const db = openDatabase();

module.exports = db;
