// Drop into your dashboard page. Map the element ids below to your existing markup (ids are suggestions).
const api = (p, o = {}) => fetch('/api' + p, { headers: { 'Content-Type': 'application/json' }, ...o }).then((r) => r.json());
const $ = (id) => document.getElementById(id);

async function refreshState() {
  const s = await api('/state');
  const t = (x) => (x ? new Date(x).toLocaleString('en-US', { hour12: false }) : '—');
  $('reed').textContent = s.reed;               // LOCKED | OPEN
  $('reed-updated').textContent = 'Updated ' + t(s.reed_updated);
  const o = s.otp_summary;                      // RIDER OTP card: "USED" + "482913 · 11/22/2026, 05:35:20"
  $('otp-status').textContent = o ? o.status : '—';
  $('otp-detail').textContent = o ? `${o.code} · ${t(o.ts)}` : 'No OTP issued yet';
  $('ir').textContent = s.ir;                   // PARCEL PRESENT | NO PARCEL
  $('weight').textContent = s.weight_g + ' G';
  $('mode').value = s.desired_mode;
  $('rfid-uid').placeholder = s.rfid_uid || 'not registered';
  if ($('owner-name')) $('owner-name').placeholder = s.owner_name || 'Owner name (shown on box LCD)';
  $('otp-list').innerHTML = (s.otps || []).map((o) => `<li>${o.code} — ${o.status}${o.status === 'ACTIVE' ? ' (' + o.remaining_s + 's)' : ''}</li>`).join('');
  $('unlock-btn').disabled = s.unlock_pending;
}
async function loadLogs() {
  const q = new URLSearchParams({ search: $('f-search').value, event: $('f-event').value, from: $('f-from').value, to: $('f-to').value });
  const rows = await api('/logs?' + q);
  const t = (x) => (x ? new Date(x).toLocaleString() : '—');
  $('log-body').innerHTML = rows.map((l) => `<tr><td>${t(l.opened)}</td><td>${t(l.closed)}</td><td>${l.weight_g ?? '—'}</td><td>${l.ir_confirmed == null ? '—' : l.ir_confirmed ? 'YES' : 'NO'}</td><td>${l.auth_label || l.auth}</td><td>${l.event}</td></tr>`).join('');
}
const exportCsv = () => { location.href = '/api/logs.csv?' + new URLSearchParams({ search: $('f-search').value, event: $('f-event').value, from: $('f-from').value, to: $('f-to').value }); };
// EXPORT PDF: window.print() on the table with a print stylesheet, or jsPDF + autotable from loadLogs() rows.

const saveCard   = () => api('/rfid', { method: 'POST', body: JSON.stringify({ uid: $('rfid-uid').value, name: $('owner-name') ? $('owner-name').value : undefined }) }).then(refreshState);
const clearCard  = () => api('/rfid', { method: 'DELETE' }).then(refreshState);
const savePass   = () => api('/passcode', { method: 'POST', body: JSON.stringify({ passcode: $('passcode').value }) }).then((r) => alert(r.error || 'Passcode synced to box'));
const unlockBox  = () => api('/unlock', { method: 'POST' }).then(refreshState);
const setMode    = (m) => api('/mode', { method: 'POST', body: JSON.stringify({ mode: m }) });
const maintTest  = (t) => api('/maintenance/test', { method: 'POST', body: JSON.stringify({ target: t }) }).then((r) => r.error && alert(r.error));

setInterval(refreshState, 2000); refreshState(); loadLogs();

const saveOwnerName = () => api('/owner-name', { method: 'POST', body: JSON.stringify({ name: $('owner-name').value }) }).then((r) => alert(r.error || 'Name synced to box')).then(refreshState);
