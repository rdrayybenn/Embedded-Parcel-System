const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');
const db = require('./db');
const { clearSession, readSession } = require('./session');
const authRoutes = require('./routes/auth');
const hardwareRoutes = require('./routes/hardware');
const dashboardRoutes = require('./routes/dashboard');
const parcelApi = require('../parcel_box/backend/parcel-api');
const { requireOwner } = require('./middleware');
const { deviceRef } = require('../parcel_box/backend/firebase-store');
const { asyncHandler, registrationOpen } = require('./util');

const root = path.join(__dirname, '..');
const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com data:; img-src 'self'; script-src 'self' 'unsafe-inline'; connect-src 'self'; base-uri 'self'; form-action 'self'"
    );
    next();
});

app.use(express.json({
    limit: '32kb',
    type: (req) => {
        const header = String(req.headers['content-type'] || '');
        if (/json|text\/plain/i.test(header)) return true;
        const length = Number(req.headers['content-length'] || 0);
        return header === '' && length > 0;
    },
}));
app.use(cookieParser());

app.get('/api/health', (req, res) => {
    res.json({ ok: true });
});
app.use('/api/auth', authRoutes);
app.use('/api/hardware', hardwareRoutes);
app.use('/api/dashboard', dashboardRoutes);
app.use('/api', parcelApi({ requireOwner }));

app.use('/api', (req, res) => {
    res.status(404).json({ error: 'Not found' });
});

function sendPage(res, file) {
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(root, file));
}

function signedInUser(req) {
    const session = readSession(req);
    if (!session?.sub) return null;
    return db.prepare('SELECT id, name, assigned_rfid_uid FROM users WHERE id = ?').get(session.sub) || null;
}

function signedIn(req) {
    return Boolean(signedInUser(req));
}

app.get('/', (req, res) => sendPage(res, 'index.html'));
app.get('/login', (req, res) => {
    if (signedIn(req)) return res.redirect('/dashboard');
    return sendPage(res, 'login.html');
});
app.get('/register', (req, res) => {
    if (signedIn(req)) return res.redirect('/dashboard');
    return sendPage(res, 'register.html');
});
app.get('/profile', (req, res) => {
    if (!signedIn(req)) {
        clearSession(res, req);
        return res.redirect('/login');
    }
    return sendPage(res, 'profile.html');
});
app.get('/owner-setup', (req, res) => {
    const user = signedInUser(req);
    if (!user) return res.redirect('/login');
    if (user.assigned_rfid_uid) return res.redirect('/dashboard');
    if (!registrationOpen(db)) return res.redirect('/');
    return sendPage(res, 'owner-setup.html');
});
app.get('/information', (req, res) => res.redirect('/hardware'));
app.get('/hardware', (req, res) => sendPage(res, 'hardware.html'));
app.get('/program', (req, res) => sendPage(res, 'program.html'));
app.get('/how-it-works', (req, res) => sendPage(res, 'how-it-works.html'));
app.get('/about', (req, res) => sendPage(res, 'about.html'));
app.get('/dashboard', asyncHandler(async (req, res) => {
    const user = signedInUser(req);
    if (!user) return res.redirect('/');
    if (!user.assigned_rfid_uid) {
        return registrationOpen(db) ? res.redirect('/owner-setup') : res.redirect('/');
    }
    const snapshot = await deviceRef.child('config/rfid_uid').get();
    if (snapshot.val() !== user.assigned_rfid_uid) return res.redirect('/');
    return sendPage(res, 'dashboard.html');
}));
app.get('/assets/app.css', (req, res) => {
    res.type('text/css');
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(root, 'assets', 'app.css'));
});
app.get('/assets/hardware-master-pinout.png', (req, res) => {
    res.sendFile(path.join(root, 'assets', 'hardware-master-pinout.png'));
});
app.get('/assets/hardware-slave-pinout.png', (req, res) => {
    res.sendFile(path.join(root, 'assets', 'hardware-slave-pinout.png'));
});
app.get('/safe-box.png', (req, res) => {
    const file = path.join(root, 'safe-box.png');
    if (!fs.existsSync(file)) return res.status(404).end();
    return res.sendFile(file);
});

app.use((req, res) => {
    res.status(404).type('text/plain; charset=utf-8').send('404 Not Found');
});

app.use((err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'Invalid JSON body' });
    }
    console.error(err);
    return res.status(500).json({ error: 'Server error' });
});

module.exports = app;
