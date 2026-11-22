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
        '',
    ].join('\n');
    fs.writeFileSync(envPath, body, 'utf8');
    console.log('Created .env with a new session secret and hardware API key.');
    console.log('Copy HARDWARE_API_KEY into the ESP-01S sketch.');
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
