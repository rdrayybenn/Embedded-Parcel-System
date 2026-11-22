const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { optionalUser, rateLimit, requireUser } = require('../middleware');
const { clearSession, setSession } = require('../session');
const { asyncHandler, publicUser, registrationOpen } = require('../util');

const router = express.Router();
const authLimit = rateLimit({ windowMs: 15 * 60 * 1000, max: 10 });
const DUMMY_HASH = bcrypt.hashSync('confidential-box-dummy-password', 12);

function normalizeEmail(value) {
    return String(value || '').trim().toLowerCase();
}

function validEmail(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 120;
}

router.get('/registration', (req, res) => {
    res.json({ open: registrationOpen(db) });
});

router.get('/status', optionalUser, (req, res) => {
    res.json({ user: req.user ? publicUser(req.user) : null });
});

router.post('/register', authLimit, asyncHandler(async (req, res) => {
    if (!registrationOpen(db)) {
        return res.status(403).json({
            error: 'Registration is closed. Set ALLOW_REGISTRATION=true in .env while the team creates accounts, then set it back to false.',
        });
    }

    const name = String(req.body?.name || '').trim().replace(/\s+/g, ' ');
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password || '');

    if (name.length < 2 || name.length > 80) {
        return res.status(400).json({ error: 'Name must be 2–80 characters' });
    }
    if (!validEmail(email)) {
        return res.status(400).json({ error: 'Enter a valid email address' });
    }
    if (password.length < 8 || password.length > 72) {
        return res.status(400).json({ error: 'Password must be 8–72 characters' });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    try {
        const info = db.prepare(`
            INSERT INTO users (name, email, password_hash, created_at)
            VALUES (@name, @email, @passwordHash, @createdAt)
        `).run({
            name,
            email,
            passwordHash,
            createdAt: new Date().toISOString(),
        });
        const id = typeof info.lastInsertRowid === 'bigint' ? Number(info.lastInsertRowid) : info.lastInsertRowid;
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
