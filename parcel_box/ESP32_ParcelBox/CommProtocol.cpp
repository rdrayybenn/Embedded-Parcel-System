#include "CommProtocol.h"
#include "Config.h"
#include <ArduinoJson.h>
#include <LittleFS.h>

// ================================================================ UnoGateway
UnoGateway::UnoGateway(HardwareSerial& ser, uint8_t rx, uint8_t tx, uint8_t wakePin)
  : _s(ser), _rx(rx), _tx(tx), _wake(wakePin) {}

void UnoGateway::begin() {
  pinMode(_wake, OUTPUT);
  digitalWrite(_wake, HIGH);
  _s.begin(9600, SERIAL_8N1, _rx, _tx);
  _awake = false;
  requestWake();                                   // Uno state unknown at ESP boot
}
void UnoGateway::requestWake() {
  digitalWrite(_wake, LOW);
  _pulse = true;
  _tPulse = _tWakeReq = millis();
}
void UnoGateway::sendRaw(const char* body) {
  DBG("[TX->Uno] %s\n", body);
  uint8_t x = 0;
  for (const char* p = body; *p; p++) x ^= (uint8_t)*p;
  char tail[6];
  snprintf(tail, sizeof(tail), "*%02X\n", x);
  _s.write('$');
  _s.write((const uint8_t*)body, strlen(body));
  _s.write((const uint8_t*)tail, strlen(tail));
}
void UnoGateway::flush() {
  for (uint8_t i = 0; i < _qn; i++) sendRaw(_q[i]);
  _qn = 0;
}
void UnoGateway::post(const char* cmd, const char* a1, const char* a2) {
  char body[56];
  snprintf(body, sizeof(body), "%s%s%s%s%s", cmd, a1 ? "," : "", a1 ? a1 : "", a2 ? "," : "", a2 ? a2 : "");
  for (char* p = body + strlen(cmd); *p; p++) if (*p == '$' || *p == '*' || *p == '\n') *p = ' ';
  if (_awake) { sendRaw(body); return; }
  DBG("[queue] Uno asleep/unknown, queued: %s\n", body);
  if (_qn == 4) { memmove(_q[0], _q[1], 3 * sizeof(_q[0])); _qn = 3; }   // drop oldest
  strlcpy(_q[_qn++], body, sizeof(_q[0]));
  if (!_pulse && millis() - _tWakeReq > 300) requestWake();
}
void UnoGateway::update() {
  uint32_t now = millis();
  if (_pulse && now - _tPulse >= 20) { digitalWrite(_wake, HIGH); _pulse = false; }
  if (_qn && !_awake) {
    if (now - _tWakeReq > 1500) { DBG("[gw] no AWAKE reply, sending anyway\n"); _awake = true; flush(); }   // Uno was already awake (no AWAKE frame will come)
  }
}
bool UnoGateway::poll(Frame& f) {
  while (_s.available()) {
    char c = (char)_s.read();
    if (c == '$') { _len = 0; _in = true; continue; }
    if (!_in) continue;
    if (c != '\n' && c != '\r') { if (_len < sizeof(_buf) - 1) _buf[_len++] = c; else _in = false; continue; }
    _in = false;
    _buf[_len] = 0;
    char* star = strrchr(_buf, '*');
    if (!star) continue;
    *star = 0;
    uint8_t x = 0;
    for (const char* p = _buf; *p; p++) x ^= (uint8_t)*p;
    if (x != (uint8_t)strtol(star + 1, nullptr, 16)) continue;
    memset(&f, 0, sizeof(f));
    char* save;
    char* tok = strtok_r(_buf, ",", &save);
    if (!tok) continue;
    strlcpy(f.cmd, tok, sizeof(f.cmd));
    while (f.argc < 3 && (tok = strtok_r(nullptr, ",", &save))) strlcpy(f.arg[f.argc++], tok, sizeof(f.arg[0]));
    DBG("[RX<-Uno] %s | %s | %s\n", f.cmd, f.arg[0], f.arg[1]);
    if (!strcmp(f.cmd, "SLEEPING")) _awake = false;
    else { _awake = true; if (!strcmp(f.cmd, "AWAKE")) flush(); }
    return true;
  }
  return false;
}

// ================================================================ RiderPortal
static const char PORTAL_HTML[] PROGMEM = R"HTML(<!doctype html><html><head><meta charset=utf-8>
<meta name=viewport content="width=device-width,initial-scale=1"><title>Parcel Box OTP</title>
<style>body{font-family:system-ui,sans-serif;background:#0d1117;color:#e6edf3;margin:0;padding:20px;text-align:center}
h1{font-size:18px;color:#58a6ff}.c{background:#161b22;border:1px solid #30363d;border-radius:10px;margin:10px auto;padding:12px;max-width:340px}
.code{font-size:30px;letter-spacing:6px;font-weight:700}.A{color:#3fb950}.U{color:#8b949e;text-decoration:line-through}.E{color:#f85149}
button{background:#238636;color:#fff;border:0;border-radius:8px;padding:12px 18px;font-size:15px}</style></head><body>
<h1>PARCEL BOX &middot; RIDER OTP</h1><p>Type <b>one</b> code on the box keypad. Each code works once, for 2 minutes.</p>
<div id=l>Loading...</div><p><button onclick="g(1)">New batch</button></p>
<script>
let d=null;async function g(n){try{d=await(await fetch('/otp'+(n?'?new=1':''))).json();r()}catch(e){}}
function r(){if(!d)return;document.getElementById('l').innerHTML=d.otps.map(o=>`<div class=c><div class="code ${o.status[0]}">${o.code}</div><small>${o.status}${o.status=='ACTIVE'?' &middot; '+o.remaining+'s':''}</small></div>`).join('')}
setInterval(()=>{if(d)d.otps.forEach(o=>{if(o.status=='ACTIVE'&&--o.remaining<=0)o.status='EXPIRED'});r()},1000);setInterval(g,5000);g();
</script></body></html>)HTML";

bool RiderPortal::fromAp() {                       // never serve OTPs to the STA/LAN side
  return _web.client().localIP() == WiFi.softAPIP();
}
void RiderPortal::sendOtpJson() {
  JsonDocument d;
  JsonArray a = d["otps"].to<JsonArray>();
  for (uint8_t i = 0; i < _otp.count(); i++) {
    JsonObject o = a.add<JsonObject>();
    OtpStatus s = _otp.status(i);
    o["code"] = _otp.code(i);
    o["status"] = s == OTPS_ACTIVE ? "ACTIVE" : s == OTPS_USED ? "USED" : "EXPIRED";
    o["remaining"] = _otp.remainingMs(i) / 1000;
  }
  String out;
  serializeJson(d, out);
  _web.sendHeader("Cache-Control", "no-store");
  _web.send(200, "application/json", out);
}
void RiderPortal::begin() {
  WiFi.softAP(AP_SSID, AP_PASS);
  _dns.start(53, "*", WiFi.softAPIP());            // captive-portal redirect
  _web.on("/", [this]() { if (!fromAp()) { _web.send(403, "text/plain", "AP only"); return; } _web.send_P(200, "text/html", PORTAL_HTML); });
  _web.on("/otp", [this]() {
    if (!fromAp()) { _web.send(403, "text/plain", "AP only"); return; }
    bool want = _web.hasArg("new");
    bool cooled = millis() - _otp.lastGeneratedMs() > 15000UL;       // rate limit: 1 batch / 15 s
    if (_otp.count() == 0 || (_otp.activeCount() == 0 && cooled) || (want && cooled)) { _otp.generateBatch(); _gen = true; }
    sendOtpJson();
  });
  _web.onNotFound([this]() { _web.sendHeader("Location", "http://192.168.4.1/"); _web.send(302, "text/plain", ""); });
  _web.begin();
}
void RiderPortal::update() { _dns.processNextRequest(); _web.handleClient(); }

// ================================================================ CloudClient
static const char* Q_FILE = "/queue.jsonl";
static const uint16_t MAX_QUEUE = 300;

uint32_t CloudClient::nowEpoch() { time_t t = time(nullptr); return t > 1700000000 ? (uint32_t)t : 0; }

void CloudClient::begin(const char* ssid, const char* password) {
  LittleFS.begin(true);
  if (File f = LittleFS.open(Q_FILE, "r")) { while (f.available()) { if (f.readStringUntil('\n').length() > 2) _queued++; } f.close(); }
  WiFi.mode(WIFI_AP_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(ssid, password);
  configTime(TZ_OFFSET_S, 0, "pool.ntp.org", "time.google.com");
  _client.setInsecure();                           // TODO: pin Cloudflare root CA with _client.setCACert() for production
  _http.setReuse(true);
  _http.setTimeout(5000);
  _evq = xQueueCreate(16, sizeof(EventRecord));
  _mx = xSemaphoreCreateMutex();
  xTaskCreatePinnedToCore(taskEntry, "cloud", 12288, this, 1, nullptr, 0);
}
void CloudClient::setTelemetry(const Telemetry& t) {
  xSemaphoreTake(_mx, portMAX_DELAY);
  bool keep = _tel.periodic;                       // don't lose an unsent periodic flag
  _tel = t;
  if (keep) _tel.periodic = true;
  xSemaphoreGive(_mx);
}
void CloudClient::requestAutoMode() {
  xSemaphoreTake(_mx, portMAX_DELAY);
  _modeOverridePending = true;
  xSemaphoreGive(_mx);
}
bool CloudClient::pushEvent(const EventRecord& e) { return xQueueSend(_evq, &e, 0) == pdTRUE; }
bool CloudClient::takeCommands(CloudCommands& c) {
  xSemaphoreTake(_mx, portMAX_DELAY);
  bool f = _cmdFresh;
  if (f) { c = _cmd; _cmdFresh = false; }
  xSemaphoreGive(_mx);
  return f;
}
void CloudClient::ackUnlock(uint32_t id, const char* r) { xSemaphoreTake(_mx, portMAX_DELAY); _ackUnlockId = id; strlcpy(_ackUnlockRes, r, sizeof(_ackUnlockRes)); xSemaphoreGive(_mx); }
void CloudClient::ackTest(uint32_t id, const char* r)   { xSemaphoreTake(_mx, portMAX_DELAY); _ackTestId = id;   strlcpy(_ackTestRes, r, sizeof(_ackTestRes));   xSemaphoreGive(_mx); }
void CloudClient::taskEntry(void* p) { static_cast<CloudClient*>(p)->run(); }

bool CloudClient::postJson(const char* path, const String& body, String* resp) {
  if (!_http.begin(_client, String(SERVER_BASE) + path)) return false;
  _http.addHeader("Content-Type", "application/json");
  _http.addHeader("X-Device-Key", DEVICE_KEY);
  int code = _http.POST(body);
  bool ok = code >= 200 && code < 300;
  if (ok && resp) *resp = _http.getString();
  _http.end();
  return ok;
}

void CloudClient::run() {
  uint32_t tSync = 0, tReconn = 0;
  for (;;) {
    EventRecord e;
    while (xQueueReceive(_evq, &e, 0) == pdTRUE) persist(e);        // always persist first (power-loss safe)
    if (WiFi.status() != WL_CONNECTED) {
      _serverOk = false;
      if (millis() - tReconn > 10000) { WiFi.reconnect(); tReconn = millis(); }
      vTaskDelay(pdMS_TO_TICKS(100));
      continue;
    }
    if (millis() - tSync >= 2000) { tSync = millis(); doSync(); }
    if (_serverOk && _queued && millis() - _tFlushFail > 5000) flushQueue();
    vTaskDelay(pdMS_TO_TICKS(50));
  }
}

static void eventToJson(const EventRecord& e, JsonObject o) {
  o["kind"] = e.kind;
  if (!strcmp(e.kind, "sleep")) {
    o["reason"] = e.reason; o["sleep_start"] = e.sleepStartEpoch; o["wake"] = e.wakeEpoch; o["duration_ms"] = e.durationMs;
    return;
  }
  o["event"] = e.event; o["auth"] = e.auth; o["otp"] = e.otp; o["result"] = e.result;
  o["opened"] = e.openedEpoch; o["closed"] = e.closedEpoch; o["opened_ms"] = e.openedMs; o["closed_ms"] = e.closedMs;
  o["weight_g"] = e.weight;
  if (e.ir >= 0) o["ir_confirmed"] = (e.ir == 1);
}
void CloudClient::persist(const EventRecord& e) {
  JsonDocument d;
  eventToJson(e, d.to<JsonObject>());
  String line;
  serializeJson(d, line);
  if (File f = LittleFS.open(Q_FILE, "a")) { f.println(line); f.close(); _queued++; }
  if (_queued > MAX_QUEUE) trimQueue();
}
void CloudClient::trimQueue() {                    // drop oldest 100 lines
  File in = LittleFS.open(Q_FILE, "r");
  File out = LittleFS.open("/q.tmp", "w");
  if (!in || !out) return;
  uint16_t i = 0, kept = 0;
  while (in.available()) { String l = in.readStringUntil('\n'); l.trim(); if (l.length() < 3 || i++ < 100) continue; out.println(l); kept++; }
  in.close(); out.close();
  LittleFS.remove(Q_FILE);
  LittleFS.rename("/q.tmp", Q_FILE);
  _queued = kept;
}
void CloudClient::flushQueue() {                   // auto-sync: send up to 5 oldest queued events
  File f = LittleFS.open(Q_FILE, "r");
  if (!f) { _queued = 0; return; }
  String body = "{\"events\":[";
  uint8_t n = 0;
  while (f.available() && n < 5) {
    String l = f.readStringUntil('\n'); l.trim();
    if (l.length() < 3) continue;
    if (n++) body += ',';
    body += l;
  }
  if (!n) { f.close(); _queued = 0; return; }
  body += "]}";
  if (!postJson("/api/device/events", body, nullptr)) { f.close(); _tFlushFail = millis(); return; }
  File out = LittleFS.open("/q.tmp", "w");
  uint16_t kept = 0;
  while (f.available()) { String l = f.readStringUntil('\n'); l.trim(); if (l.length() >= 3) { out.println(l); kept++; } }
  f.close(); out.close();
  LittleFS.remove(Q_FILE);
  LittleFS.rename("/q.tmp", Q_FILE);
  _queued = kept;
}

void CloudClient::doSync() {
  Telemetry t;
  uint32_t aU, aT;
  bool modeOverridePending;
  char rU[14], rT[14];
  xSemaphoreTake(_mx, portMAX_DELAY);
  t = _tel; aU = _ackUnlockId; aT = _ackTestId;
  modeOverridePending = _modeOverridePending;
  strlcpy(rU, _ackUnlockRes, sizeof(rU)); strlcpy(rT, _ackTestRes, sizeof(rT));
  xSemaphoreGive(_mx);

  JsonDocument d;
  d["mode"] = t.mode; d["door"] = t.doorOpen ? "OPEN" : "LOCKED"; d["ir"] = t.irPresent;
  d["weight_g"] = t.weight; d["weight_valid"] = t.weightValid; d["uno_awake"] = t.unoAwake; d["uptime_s"] = t.uptimeS;
  d["periodic"] = t.periodic; d["queued"] = _queued; d["epoch"] = nowEpoch();
  if (modeOverridePending) d["mode_override"] = "AUTO";
  JsonArray oa = d["otps"].to<JsonArray>();
  for (uint8_t i = 0; i < t.otpCount; i++) {
    JsonObject o = oa.add<JsonObject>();
    o["code"] = t.otps[i].code; o["status"] = t.otps[i].status; o["remaining_s"] = t.otps[i].remaining;
  }
  if (aU) { JsonObject a = d["ack_unlock"].to<JsonObject>(); a["id"] = aU; a["result"] = rU; }
  if (aT) { JsonObject a = d["ack_test"].to<JsonObject>();   a["id"] = aT; a["result"] = rT; }
  String body, resp;
  serializeJson(d, body);
  if (!postJson("/api/device/sync", body, &resp)) { _serverOk = false; return; }
  _serverOk = true;

  JsonDocument r;
  if (deserializeJson(r, resp)) return;
  const bool modeOverrideAcked = modeOverridePending && !strcmp(r["mode_override_ack"] | "", "AUTO");
  CloudCommands c;
  memset(&c, 0, sizeof(c));
  strlcpy(c.mode, r["mode"] | "", sizeof(c.mode));
  c.modeOverrideAck = modeOverrideAcked;
  if (r["rfid_uid"].is<const char*>()) { c.hasRfid = true; strlcpy(c.rfidUid, r["rfid_uid"], sizeof(c.rfidUid)); }
  if (r["passcode_hash"].is<const char*>()) { c.hasPass = true; strlcpy(c.passHash, r["passcode_hash"], sizeof(c.passHash)); }
  if (r["owner_name"].is<const char*>()) { c.hasName = true; strlcpy(c.ownerName, r["owner_name"], sizeof(c.ownerName)); }
  if (r["wifi_ssid"].is<const char*>() && strlen(r["wifi_ssid"] | "") > 0) {
    c.hasWifi = true;
    strlcpy(c.staSsid, r["wifi_ssid"], sizeof(c.staSsid));
    strlcpy(c.staPass, r["wifi_pass"] | "", sizeof(c.staPass));
  }
  JsonObject u = r["unlock"].as<JsonObject>();
  if (!u.isNull()) { c.unlockId = u["id"]; c.unlockTtl = u["ttl_s"]; }
  JsonObject te = r["test"].as<JsonObject>();
  if (!te.isNull()) { c.testId = te["id"]; strlcpy(c.testTarget, te["target"] | "", sizeof(c.testTarget)); }

  xSemaphoreTake(_mx, portMAX_DELAY);
  _cmd = c; _cmdFresh = true;
  if (modeOverrideAcked) _modeOverridePending = false;
  if (_ackUnlockId == aU) _ackUnlockId = 0;
  if (_ackTestId == aT) _ackTestId = 0;
  if (t.periodic) _tel.periodic = false;
  xSemaphoreGive(_mx);
}
