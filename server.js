const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const root = __dirname;
const envPath = path.join(root, '.env');

if (!fs.existsSync(envPath)) {
    const body = [
        'PORT=8080',
        'HOST=127.0.0.1',
        `JWT_SECRET=${crypto.randomBytes(32).toString('hex')}`,
        `HARDWARE_API_KEY=${crypto.randomBytes(24).toString('hex')}`,
        'COOKIE_SECURE=',
        'ALLOW_REGISTRATION=',
        'DATABASE_PATH=./data/confidential-box.db',
        'DEVICE_ID=parcel-box-1',
        'FIREBASE_DATABASE_URL=https://pareceive-77795-default-rtdb.asia-southeast1.firebasedatabase.app',
        'GOOGLE_APPLICATION_CREDENTIALS=',
        'DEVICE_KEY=',
        'PASS_SALT=',
        'DEVICE_STALE_AFTER_MS=30000',
        '',
    ].join('\n');
    fs.writeFileSync(envPath, body, 'utf8');
    console.log('Created .env with a new session secret and hardware API key.');
    console.log('Provision HARDWARE_API_KEY securely on the ESP32 device.');
}

require('dotenv').config({ path: envPath });

const { hardwareKey, jwtSecret } = require('./src/session');
jwtSecret();
hardwareKey();

const app = require('./src/app');
const port = Number(process.env.PORT || 8080);
const host = process.env.HOST || '127.0.0.1';

app.listen(port, host, () => {
    console.log(`Confidential Box listening on http://${host}:${port}`);
});
