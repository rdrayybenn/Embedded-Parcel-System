const fs = require('fs');

const env = Object.fromEntries(fs.readFileSync('.env', 'utf8').split(/\r?\n/).filter(Boolean).map((line) => {
    const index = line.indexOf('=');
    return [line.slice(0, index), line.slice(index + 1)];
}));

const base = process.env.API_BASE_URL || 'http://127.0.0.1:8080';
const key = env.HARDWARE_API_KEY;
let cookie = '';
const failures = [];

function jar(res) {
    const raw = typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie')].filter(Boolean);
    const parts = raw.map((item) => item.split(';')[0]).filter(Boolean);
    if (parts.length) cookie = parts.join('; ');
}

async function req(path, options = {}) {
    const headers = { ...(options.headers || {}) };
    if (cookie) headers.cookie = cookie;
    const res = await fetch(base + path, { ...options, headers, redirect: 'manual' });
    jar(res);
    const text = await res.text();
    let body = text;
    try { body = text ? JSON.parse(text) : null; } catch { /* csv or html */ }
    return { status: res.status, body, headers: res.headers };
}

function check(name, cond, detail) {
    if (!cond) failures.push(`${name} :: ${detail}`);
    else console.log('ok', name);
}

(async () => {
    const health = await req('/api/health');
    check('health', health.status === 200 && health.body.ok, health.status);

    const dash = await req('/dashboard');
    check('dashboard public', dash.status === 200, `${dash.status}`);

    const privateLogs = await req('/api/dashboard/logs');
    check('dashboard logs require sign-in', privateLogs.status === 401, privateLogs.status);

    const bad = await req('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'A', email: 'nope', password: 'short' }),
    });
    check('register validation', bad.status === 400, `${bad.status} ${JSON.stringify(bad.body)}`);

    const reg = await req('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ardie Raven', email: 'owner@pareceive.tech', password: 'parcel-box-88' }),
    });
    check('register', reg.status === 201 && reg.body.user.email === 'owner@pareceive.tech', `${reg.status} ${JSON.stringify(reg.body)}`);
    const setCookie = (reg.headers.getSetCookie?.() || [reg.headers.get('set-cookie')]).join(';');
    check('cookie httponly', /httponly/i.test(setCookie), setCookie);

    const closed = await req('/api/auth/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Second Person', email: 'second@pareceive.tech', password: 'parcel-box-88' }),
    });
    check('registration closes', closed.status === 403, closed.status);

    const me = await req('/api/auth/me');
    check('me', me.status === 200 && me.body.user.name === 'Ardie Raven', me.status);

    const wrong = await req('/api/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'owner@pareceive.tech', password: 'wrong-password' }),
    });
    check('bad password', wrong.status === 401, wrong.status);

    const nokey = await req('/api/hardware/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event_type: 'DOOR_EVENT' }),
    });
    check('hardware rejects missing key', nokey.status === 401, nokey.status);

    const log = await req('/api/hardware/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({
            weight_grams: 842.5,
            door_status: 'closed',
            door_opened_at: '2026-11-22T05:10:00Z',
            door_closed_at: '2026-11-22T05:10:42Z',
            rfid_uid: 'a1:b2:c3:d4',
            ir_parcel_present: 1,
            event_type: 'deposit',
        }),
    });
    check('deposit log', log.status === 201, `${log.status} ${JSON.stringify(log.body)}`);

    const intr = await req('/api/hardware/log', {
        method: 'POST',
        headers: { 'content-type': 'text/plain', 'x-api-key': key },
        body: JSON.stringify({
            weight_grams: 10,
            door_status: 'OPEN',
            ir_parcel_present: false,
            event_type: 'INTRUSION_ALERT',
        }),
    });
    check('intrusion log', intr.status === 201, `${intr.status} ${JSON.stringify(intr.body)}`);

    const event = {
        device_id: 'parcel-box-1',
        event_id: 'check-event-001',
        event_type: 'DOOR_EVENT',
        door_status: 'CLOSED',
        ir_parcel_present: false,
        timestamp: new Date().toISOString(),
    };
    const eventFirst = await req('/api/hardware/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify(event),
    });
    const eventRetry = await req('/api/hardware/log', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify(event),
    });
    check('event retry is deduplicated', eventFirst.status === 201 && eventRetry.status === 200
        && eventFirst.body.id === eventRetry.body.id && eventRetry.body.duplicate, JSON.stringify(eventRetry.body));

    const telemetry = await req('/api/hardware/telemetry', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({
            device_id: 'parcel-box-1',
            weight_grams: 842.5,
            door_status: 'CLOSED',
            ir_parcel_present: true,
            timestamp: new Date().toISOString(),
            uptime_ms: 123456,
            firmware_version: 'test-fw',
        }),
    });
    check('telemetry accepted', telemetry.status === 202 && telemetry.body.device_id === 'parcel-box-1', JSON.stringify(telemetry.body));

    const otp = await req('/api/hardware/rider-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ code: 482913, action: 'generate', ttl_seconds: 120 }),
    });
    check('otp generate', otp.status === 201 && otp.body.code === '482913', JSON.stringify(otp.body));

    const used = await req('/api/hardware/rider-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ code: '482913', action: 'consume' }),
    });
    check('otp consume', used.status === 200 && used.body.verified, JSON.stringify(used.body));

    const again = await req('/api/hardware/rider-code', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ code: '482913', action: 'consume' }),
    });
    check('otp reuse blocked', again.status === 409, again.status);

    const rfid = await req('/api/dashboard/rfid', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assigned_rfid_uid: 'A1 B2 C3 D4' }),
    });
    check('save rfid', rfid.status === 200 && rfid.body.user.assigned_rfid_uid === 'A1B2C3D4', JSON.stringify(rfid.body));

    const logs = await req('/api/dashboard/logs?q=A1B2');
    check(
        'logs filter and live state',
        logs.status === 200 && logs.body.pagination.total === 1
            && logs.body.state.lock_label === 'Locked'
            && logs.body.state.weight_grams === 842.5
            && logs.body.device.online
            && logs.body.device.firmware_version === 'test-fw',
        JSON.stringify({ total: logs.body.pagination?.total, state: logs.body.state, device: logs.body.device })
    );

    const all = await req('/api/dashboard/logs');
    check('latest event retained with live readings', all.body.state.last_event === 'DOOR_EVENT'
        && all.body.state.ir_parcel_present === true, JSON.stringify(all.body.state));
    check('rfid cards', all.body.rfid_cards?.[0]?.assigned_rfid_uid === 'A1B2C3D4', JSON.stringify(all.body.rfid_cards));

    const csv = await req('/api/dashboard/logs?format=csv&event_type=DEPOSIT');
    check('csv', csv.status === 200 && String(csv.body).includes('A1B2C3D4'), String(csv.body).slice(0, 300));

    const unlock = await req('/api/dashboard/remote-unlock', { method: 'POST' });
    check('queue unlock', unlock.status === 201 && unlock.body.command === 'UNLOCK', JSON.stringify(unlock.body));
    const dup = await req('/api/dashboard/remote-unlock', { method: 'POST' });
    check('unlock dedupe', dup.status === 200 && dup.body.already_queued === true, JSON.stringify(dup.body));

    const poll = await req('/api/hardware/commands', { headers: { 'x-api-key': key } });
    check(
        'poll delivers',
        poll.status === 200 && poll.body.commands.length === 1 && poll.body.authorized_rfid_uids.includes('A1B2C3D4'),
        JSON.stringify(poll.body)
    );
    const result = await req(`/api/hardware/commands/${unlock.body.id}/result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ outcome: 'EXECUTED' }),
    });
    const duplicateResult = await req(`/api/hardware/commands/${unlock.body.id}/result`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': key },
        body: JSON.stringify({ outcome: 'EXECUTED' }),
    });
    check('unlock result is acknowledged idempotently', result.status === 201
        && duplicateResult.status === 200 && duplicateResult.body.duplicate, JSON.stringify(duplicateResult.body));
    const unlockState = await req('/api/dashboard/logs');
    check('dashboard shows unlock result', unlockState.body.remote_unlock?.status === 'EXECUTED',
        JSON.stringify(unlockState.body.remote_unlock));
    const poll2 = await req('/api/hardware/commands', { headers: { 'x-api-key': key } });
    check('poll once', poll2.body.commands.length === 0, JSON.stringify(poll2.body));

    const out = await req('/api/auth/logout', { method: 'POST' });
    check('logout', out.status === 200, out.status);
    const gone = await req('/api/dashboard/logs');
    check('logs require sign-in after logout', gone.status === 401, gone.status);

    const home = await req('/');
    check('landing login link', home.status === 200 && String(home.body).includes('href="/login"'), home.status);

    if (failures.length) {
        console.error('FAILURES');
        failures.forEach((item) => console.error(item));
        process.exit(1);
    }
    console.log('all checks passed');
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
