const { applicationDefault, getApps, initializeApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');

const databaseUrl = process.env.FIREBASE_DATABASE_URL;
if (!databaseUrl) {
  throw new Error('FIREBASE_DATABASE_URL is required');
}

const deviceId = process.env.DEVICE_ID || 'parcel-box-1';
if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(deviceId)) {
  throw new Error('DEVICE_ID must contain 1-64 letters, digits, dots, underscores, or hyphens');
}

const appName = 'parcel-box';
const app = getApps().find((candidate) => candidate.name === appName)
  || initializeApp({
    credential: applicationDefault(),
    databaseURL: databaseUrl,
  }, appName);

const database = getDatabase(app);
const deviceRef = database.ref(`devices/${deviceId}`);
const defaultConfig = {
  mode: 'AUTO',
  rfid_uid: '',
  passcode_hash: '',
  owner_name: '',
  sta_ssid: '',
  sta_pass: '',
  unlock: null,
  test: null,
};

async function getConfig() {
  const snapshot = await deviceRef.child('config').get();
  return { ...defaultConfig, ...(snapshot.val() || {}) };
}

async function nextId(name) {
  const result = await deviceRef.child(`meta/${name}`).transaction((current) => {
    const value = Number(current) || 0;
    return value >= 0x7ffffffe ? 1 : value + 1;
  });
  if (!result.committed) throw new Error(`Could not allocate ${name}`);
  return Number(result.snapshot.val());
}

module.exports = {
  database,
  deviceId,
  deviceRef,
  defaultConfig,
  getConfig,
  nextId,
};
