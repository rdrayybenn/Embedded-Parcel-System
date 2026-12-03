const express = require('express');
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const db = require('../db');
const { optionalUser, rateLimit, requireUser } = require('../middleware');
const { clearSession, setSession } = require('../session');
const { asyncHandler, idOf, normalizeUid, publicUser, registrationOpen } = require('../util');
const { deviceRef } = require('../../parcel_box/backend/firebase-store');

const router = express.Router();
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });
const DUMMY_HASH = bcrypt.hashSync('confidential-box-dummy-password', 12);

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function validEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120;
}

function validSetupToken(value) {
    const expected = Buffer.from(process.env.OWNER_SETUP_TOKEN || '');
    const provided = Buffer.from(String(value || ''));
    return expected.length > 0 && expected.length === provided.length
        && crypto.timingSafeEqual(expected, provided);
}

router.get('/registration', (req, res) => {
    res.json({ open: registrationOpen(db) });
});

router.get('/status', optionalUser, (req, res) => {
    res.json({ user: req.user ? publicUser(req.user) : null });
});

router.post('/register', authLimit, asyncHandler(async (req, res) => {
    if (!registrationOpen(db)) {
        return res.status(403).json({ error: 'Owner setup is closed' });
    }

    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    const rfid = normalizeUid(req.body?.owner_rfid_uid);

    if (name.length < 2 || name.length > 80) {
        return res.status(400).json({ error: 'Name must be 2–80 characters' });
    }
    if (!validEmail(email)) {
        return res.status(400).json({ error: 'Enter a valid email address' });
    }
    if (password.length < 8 || password.length > 72) {
        return res.status(400).json({ error: 'Password must be 8–72 characters' });
    }
    if (!validSetupToken(req.body?.setup_token)) {
        return res.status(403).json({ error: 'Invalid owner setup token' });
    }
    if (rfid.error || !rfid.uid) {
        return res.status(400).json({ error: rfid.error || 'Owner RFID UID is required' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    try {
        const createOwner = db.transaction(() => {
            if (!registrationOpen(db)) return null;
            const info = db.prepare(`
                INSERT INTO users (name, email, password_hash, assigned_rfid_uid, created_at)
                VALUES (@name, @email, @passwordHash, @rfid, @createdAt)
            `).run({
                name,
                email,
                passwordHash,
                rfid: rfid.uid,
                createdAt: new Date().toISOString(),
            });
            const id = idOf(info);
            db.prepare(`
                INSERT INTO app_settings (key, value) VALUES ('owner_setup_completed', ?)
            `).run(String(id));
            return id;
        });
        const id = createOwner();
        if (!id) return res.status(403).json({ error: 'Owner setup has already been completed' });

        try {
            await deviceRef.child('config').update({
                rfid_uid: rfid.uid,
                owner_name: name.replace(/[^ -~]|[,$*]/g, '').slice(0, 16),
            });
        } catch (error) {
            db.prepare('DELETE FROM users WHERE id = ?').run(id);
            db.prepare("DELETE FROM app_settings WHERE key = 'owner_setup_completed' AND value = ?").run(String(id));
            throw error;
        }

        const user = db.prepare(`
            SELECT id, name, email, assigned_rfid_uid, created_at FROM users WHERE id = ?
        `).get(id);
        setSession(res, req, user.id);
        return res.status(201).json({ user: publicUser(user) });
    } catch (error) {
        if (String(error.message).includes('UNIQUE')) {
            return res.status(409).json({ error: 'An account with that email already exists' });
        }
        throw error;
    }
}));

router.post('/claim-owner', authLimit, requireUser, asyncHandler(async (req, res) => {
    if (!registrationOpen(db)) {
        return res.status(403).json({ error: 'Owner setup has already been completed' });
    }
    if (!validSetupToken(req.body?.setup_token)) {
        return res.status(403).json({ error: 'Invalid owner setup token' });
    }
    const rfid = normalizeUid(req.body?.owner_rfid_uid);
    if (rfid.error || !rfid.uid) {
        return res.status(400).json({ error: rfid.error || 'Owner RFID UID is required' });
    }

    const claimOwner = db.transaction(() => {
        if (!registrationOpen(db)) return false;
        const taken = db.prepare(`
            SELECT id FROM users WHERE assigned_rfid_uid = ? AND id != ?
        `).get(rfid.uid, req.user.id);
        if (taken) return false;
        db.prepare('UPDATE users SET assigned_rfid_uid = ? WHERE id = ?').run(rfid.uid, req.user.id);
        db.prepare(`
            INSERT INTO app_settings (key, value) VALUES ('owner_setup_completed', ?)
        `).run(String(req.user.id));
        return true;
    });
    if (!claimOwner()) {
        return res.status(409).json({ error: 'Owner setup has already been completed or the RFID is in use' });
    }

    try {
        await deviceRef.child('config').update({
            rfid_uid: rfid.uid,
            owner_name: String(req.user.name || '').replace(/[^ -~]|[,$*]/g, '').slice(0, 16),
        });
    } catch (error) {
        db.prepare('UPDATE users SET assigned_rfid_uid = NULL WHERE id = ?').run(req.user.id);
        db.prepare("DELETE FROM app_settings WHERE key = 'owner_setup_completed' AND value = ?").run(String(req.user.id));
        throw error;
    }

    const user = db.prepare(`
        SELECT id, name, email, assigned_rfid_uid, created_at FROM users WHERE id = ?
    `).get(req.user.id);
    return res.json({ user: publicUser(user) });
}));

router.post('/login', authLimit, asyncHandler(async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const hash = user?.password_hash || DUMMY_HASH;
    const match = await bcrypt.compare(password, hash);

    if (!user || !match) {
        return res.status(401).json({ error: 'Invalid email or password' });
    }

    setSession(res, req, user.id);
    return res.json({ user: publicUser(user) });
}));

router.post('/logout', (req, res) => {
    clearSession(res, req);
    res.json({ ok: true });
});

router.get('/me', requireUser, (req, res) => {
    res.json({ user: publicUser(req.user) });
});

module.exports = router;
