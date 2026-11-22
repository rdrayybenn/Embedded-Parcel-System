const crypto = require('crypto');
const jwt = require('jsonwebtoken');

const COOKIE = 'cb_session';
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

function jwtSecret() {
    const secret = (process.env.JWT_SECRET || '').trim();
    if (secret.length < 24 || secret.startsWith('replace-with')) {
        throw new Error('JWT_SECRET must be a random string of at least 24 characters in .env');
    }
    return secret;
}

function hardwareKey() {
    const key = (process.env.HARDWARE_API_KEY || '').trim();
    if (key.length < 16 || key.startsWith('replace-with')) {
        throw new Error('HARDWARE_API_KEY must be a random string of at least 16 characters in .env');
    }
    return key;
}

function secureCookie(req) {
    const flag = (process.env.COOKIE_SECURE || '').trim().toLowerCase();
    if (flag === 'true') return true;
    if (flag === 'false') return false;
    return Boolean(req.secure);
}

function cookieOptions(req) {
    return {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookie(req),
        path: '/',
        maxAge: WEEK_MS,
    };
}

function signSession(userId) {
    return jwt.sign({ sub: userId }, jwtSecret(), { expiresIn: '7d' });
}

function readSession(req) {
    const token = req.cookies?.[COOKIE];
    if (!token) return null;
    try {
        return jwt.verify(token, jwtSecret());
    } catch {
        return null;
    }
}

function setSession(res, req, userId) {
    res.cookie(COOKIE, signSession(userId), cookieOptions(req));
}

function clearSession(res, req) {
    res.clearCookie(COOKIE, {
        httpOnly: true,
        sameSite: 'lax',
        secure: secureCookie(req),
        path: '/',
    });
}

function keysMatch(presented) {
    const left = crypto.createHash('sha256').update(String(presented)).digest();
    const right = crypto.createHash('sha256').update(hardwareKey()).digest();
    return crypto.timingSafeEqual(left, right);
}

module.exports = {
    COOKIE,
    readSession,
    setSession,
    clearSession,
    keysMatch,
    jwtSecret,
    hardwareKey,
};
