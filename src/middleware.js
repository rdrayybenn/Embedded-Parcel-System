const db = require('./db');
const { keysMatch, readSession } = require('./session');
const { deviceRef } = require('../parcel_box/backend/firebase-store');

const hits = new Map();

function rateLimit({ windowMs, max }) {
    return (req, res, next) => {
        const key = req.ip || req.socket.remoteAddress || 'local';
        const now = Date.now();
        const entry = hits.get(key);
        if (!entry || entry.reset < now) {
            hits.set(key, { count: 1, reset: now + windowMs });
            return next();
        }
        entry.count += 1;
        if (entry.count > max) {
            return res.status(429).json({ error: 'Too many attempts. Wait a few minutes and try again.' });
        }
        return next();
    };
}

function requireUser(req, res, next) {
    const session = readSession(req);
    if (!session?.sub) {
        return res.status(401).json({ error: 'Sign in required' });
    }
    const user = db.prepare(`
        SELECT id, name, email, assigned_rfid_uid, created_at
        FROM users
        WHERE id = ?
    `).get(session.sub);
    if (!user) {
        return res.status(401).json({ error: 'Sign in required' });
    }
    req.user = user;
    return next();
}

function requireOwner(req, res, next) {
    const session = readSession(req);
    if (!session?.sub) {
        return res.status(401).json({ error: 'Sign in required' });
    }
    const user = db.prepare(`
        SELECT id, name, email, assigned_rfid_uid, created_at
        FROM users
        WHERE id = ?
    `).get(session.sub);
    if (!user) {
        return res.status(401).json({ error: 'Sign in required' });
    }
    if (!user.assigned_rfid_uid) {
        return res.status(403).json({ error: 'An enrolled owner RFID card is required' });
    }

    req.user = user;
    return deviceRef.child('config/rfid_uid').get()
        .then((snapshot) => {
            if (snapshot.val() !== user.assigned_rfid_uid) {
                return res.status(403).json({ error: 'This account is not authorized for the parcel-box dashboard' });
            }
            return next();
        })
        .catch(next);
}

function optionalUser(req, res, next) {
    const session = readSession(req);
    if (!session?.sub) return next();
    const user = db.prepare(`
        SELECT id, name, email, assigned_rfid_uid, created_at
        FROM users
        WHERE id = ?
    `).get(session.sub);
    if (user) req.user = user;
    return next();
}

function requireApiKey(req, res, next) {
    try {
        if (!keysMatch(req.get('X-API-Key') || '')) {
            return res.status(401).json({ error: 'Invalid API key' });
        }
    } catch (error) {
        console.error(error.message);
        return res.status(500).json({ error: 'Hardware API key is not configured' });
    }
    return next();
}

module.exports = {
    rateLimit,
    requireUser,
    requireOwner,
    optionalUser,
    requireApiKey,
};
