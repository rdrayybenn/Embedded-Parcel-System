// ===== ESP32_ParcelBox.ino : network master, lock + security controller (3.3V) =====
// PIN MAP (see Pins.h): GPIO17 = wake pulse -> Uno D2 | GPIO15 = UART2 TX -> Uno D4 | GPIO16 = UART2 RX <- Uno D7 (1k/2k divider)
//                       GPIO32 relay (active-LOW) | GPIO35 reed | RC522: SS5 RST23 SCK18 MOSI19 MISO21
#include "Pins.h"
#include "Config.h"
#include "ParcelSensors.h"
#include "CommProtocol.h"
#include "OtpManager.h"
#include "LockController.h"
#include <Preferences.h>
#include "mbedtls/sha256.h"

enum SystemMode : uint8_t { MODE_AUTO, MODE_MAINTENANCE, MODE_SLEEP };
static const uint32_t PERIODIC_LOG_MS = 180000UL;    // 3-minute rubric log
static const uint8_t  MAX_FAILS = 5;
static const uint32_t LOCKOUT_MS = 30000UL;

ReedSwitch reed(PIN_REED);
SolenoidRelay relay(PIN_RELAY);
RfidReader rfid(RFID_SS, RFID_RST, RFID_SCK, RFID_MISO, RFID_MOSI);
UnoGateway uno(Serial2, UART2_RX, UART2_TX, PIN_WAKE_UNO);
OtpManager otp;
RiderPortal portal(otp);
CloudClient cloud;
LockController lockCtl(reed, relay, uno);
Preferences prefs;

SystemMode currentMode = MODE_AUTO;
String ownerUid, ownerPassHash, ownerName, staSsid, staPass;
float lastWeight = 0;
bool lastIr = false, lastWeightValid = false;
uint32_t lastUnlockId = 0, lastTestId = 0;
uint32_t pendingTareTestId = 0, tareTestStarted = 0;
uint8_t failCount = 0;
uint32_t lockoutUntil = 0, tPeriodic = 0, tTel = 0, tSens = 0, sleepStartMs = 0, sleepStartEpoch = 0;
bool unoSleeping = false, periodicFlag = false, tareAwaitingSensors = false, tareAwaitingReply = false;
bool physicalWakeAutoPending = false;
bool wifiPrefsSet = false;

const char* modeName(SystemMode m) { return m == MODE_AUTO ? "AUTO" : m == MODE_MAINTENANCE ? "MAINTENANCE" : "SLEEP"; }
SystemMode parseMode(const char* s) { return !strcmp(s, "MAINTENANCE") ? MODE_MAINTENANCE : !strcmp(s, "SLEEP") ? MODE_SLEEP : MODE_AUTO; }

String sha256Hex(const String& in) {
  uint8_t h[32];
  mbedtls_sha256_context c;
  mbedtls_sha256_init(&c);
  mbedtls_sha256_starts(&c, 0);
  mbedtls_sha256_update(&c, (const uint8_t*)in.c_str(), in.length());
  mbedtls_sha256_finish(&c, h);
  mbedtls_sha256_free(&c);
  char b[3];
  String o;
  for (uint8_t i = 0; i < 32; i++) { snprintf(b, sizeof(b), "%02x", h[i]); o += b; }
  return o;
}

void logActivity(const char* event, const char* auth, const char* result, const char* otpCode = "") {
  EventRecord e;
  memset(&e, 0, sizeof(e));
  strlcpy(e.kind, "activity", sizeof(e.kind)); strlcpy(e.event, event, sizeof(e.event)); strlcpy(e.auth, auth, sizeof(e.auth));
  strlcpy(e.result, result, sizeof(e.result)); strlcpy(e.otp, otpCode, sizeof(e.otp));
  e.closedEpoch = CloudClient::nowEpoch(); e.closedMs = millis(); e.ir = -1;
  cloud.pushEvent(e);
}

void setMode(SystemMode m) {
  if (m == currentMode) return;
  if (!lockCtl.idle()) return;                      // never change mode mid-unlock; retried on next sync
  currentMode = m;
  Serial.printf("[mode] -> %s\n", modeName(m));
  uno.post("MODE", m == MODE_AUTO ? "A" : m == MODE_MAINTENANCE ? "M" : "S");   // queues + wakes Uno if asleep
}

bool lockedOut() { return millis() < lockoutUntil; }
void registerFail(const char* auth, const char* why) {
  logActivity("Door event", auth, why);
  if (++failCount >= MAX_FAILS) { failCount = 0; lockoutUntil = millis() + LOCKOUT_MS; uno.post("LCD", "TOO MANY TRIES", "Locked 30s"); }
}

void rejectLockedOut() {                           // too many wrong tries: say so instead of "INVALID"
  uno.post("BEEPERR");
  uno.post("LCD", "TOO MANY TRIES", "Wait 30 seconds");
  uno.post("DONE");
}

void rejectBusy() {                                // door open / lock busy: tell the user, never consume the code
  DBG("[auth] refused: lock busy or door open (reedOpen=%d)\n", reed.isOpen());
  uno.post("BEEPERR");
  uno.post("LCD", reed.isOpen() ? "CLOSE THE DOOR" : "SYSTEM BUSY", reed.isOpen() ? "THEN TRY AGAIN" : "PLEASE WAIT");
  uno.post("DONE");
}

// ---------------------------------------------------------------- Uno frames
void onOtp(const char* code) {
  if (lockedOut()) { rejectLockedOut(); return; }
  if (currentMode != MODE_AUTO) { uno.post("OTP_BAD"); return; }
  if (!lockCtl.idle()) { rejectBusy(); return; }
  OtpResult r = otp.consume(code);
  Serial.printf("[otp] result=%d uno_awake=%d reed_open=%d\n", (int)r, uno.awake(), reed.isOpen());
  if (r == OTP_OK) {
    failCount = 0;
    uno.post("OTP_OK");
    if (!lockCtl.trigger("OTP", "Deposit", code)) { uno.post("LCD", "CLOSE DOOR", "FIRST"); uno.post("DONE"); }
  } else {
    uno.post("OTP_BAD");
    registerFail("OTP", r == OTP_EXPIRED ? "OTP EXPIRED" : r == OTP_USED ? "OTP REUSED" : "OTP INVALID");
  }
}
void onPass(const char* code) {
  if (lockedOut()) { rejectLockedOut(); return; }
  if (currentMode != MODE_AUTO) { uno.post("PASS_BAD"); return; }
  bool good = ownerPassHash.length() == 64 && sha256Hex(String(PASS_SALT) + code) == ownerPassHash;
  if (good && lockCtl.alarmActive()) {              // owner authenticates while the alarm is sounding: silence it
    failCount = 0;
    uno.post("PASS_OK");                            // clears the Uno's "VERIFYING..." state
    lockCtl.silenceAlarm("PASSCODE");
    logActivity("Door event", "PASSCODE", "ALARM CLEARED BY OWNER");
    return;
  }
  if (!lockCtl.idle()) { rejectBusy(); return; }
  if (good) {
    failCount = 0;
    uno.post("PASS_OK");
    if (!lockCtl.trigger("PASSCODE", "Retrieval")) { uno.post("LCD", "CLOSE DOOR", "FIRST"); uno.post("DONE"); }
  } else {
    uno.post("PASS_BAD");
    registerFail("PASSCODE", "WRONG PASSCODE");
  }
}
void handleFrame(const Frame& f) {
  Serial.printf("[rx] %s %s\n", f.cmd, strcmp(f.cmd, "PASS") ? f.arg[0] : "******");
  if (!strcmp(f.cmd, "OTP")) onOtp(f.arg[0]);
  else if (!strcmp(f.cmd, "PASS")) onPass(f.arg[0]);
  else if (!strcmp(f.cmd, "MEAS")) {
    lastWeightValid = !f.arg[2][0] || !strcmp(f.arg[2], "OK");
    if (lastWeightValid) lastWeight = atof(f.arg[0]);
    lastIr = f.arg[1][0] == '1';
    lockCtl.onMeasurement(lastWeight, lastIr);
  }
  else if (!strcmp(f.cmd, "SENS")) {
    lastWeightValid = !f.arg[2][0] || !strcmp(f.arg[2], "OK");
    if (lastWeightValid) lastWeight = atof(f.arg[0]);
    lastIr = f.arg[1][0] == '1';
    if (pendingTareTestId && tareAwaitingSensors) {
      tareAwaitingSensors = false;
      tareAwaitingReply = true;
      uno.post("LCD", "RE-TARING", "LOAD CELL...");
      uno.post("TARE");
    }
  }
  else if (!strcmp(f.cmd, "TARED") && pendingTareTestId && tareAwaitingReply) {
    const bool success = !strcmp(f.arg[0], "OK");
    cloud.ackTest(pendingTareTestId, success ? "OK" : "TARE_FAILED");
    uno.post("LCD", success ? "TARE COMPLETE" : "TARE FAILED", success ? "Load cell ready" : "Check HX711");
    pendingTareTestId = 0;
    tareAwaitingReply = false;
  }
  else if (!strcmp(f.cmd, "WAKEKEY")) {
    if (currentMode != MODE_MAINTENANCE) {
      DBG("[wake] physical keypad wake; requesting AUTO\n");
      setMode(MODE_AUTO);
      physicalWakeAutoPending = true;
      prefs.putBool("wake_auto_pending", true);
      cloud.requestAutoMode();
      uno.post("PORTAL", AP_SSID);
    }
    else uno.post("LCD", "MAINTENANCE", "MODE");
  }
  else if (!strcmp(f.cmd, "SLEEPING")) { unoSleeping = true; sleepStartMs = millis(); sleepStartEpoch = CloudClient::nowEpoch(); }
  else if (!strcmp(f.cmd, "AWAKE")) {
    if (unoSleeping) {                               // sleep start / wake / duration log
      EventRecord e; memset(&e, 0, sizeof(e));
      strlcpy(e.kind, "sleep", sizeof(e.kind)); strlcpy(e.reason, f.arg[0], sizeof(e.reason));
      e.sleepStartEpoch = sleepStartEpoch; e.wakeEpoch = CloudClient::nowEpoch(); e.durationMs = millis() - sleepStartMs;
      cloud.pushEvent(e);
      unoSleeping = false;
    }
    if (!strcmp(f.arg[0], "BOOT")) { uno.post("MODE", currentMode == MODE_AUTO ? "A" : currentMode == MODE_MAINTENANCE ? "M" : "S"); }
  }
}

// ---------------------------------------------------------------- Cloud commands
void handleCloud() {
  CloudCommands c;
  if (!cloud.takeCommands(c)) return;
  if (c.mode[0]) {
    if (physicalWakeAutoPending && !strcmp(c.mode, "SLEEP")) {
      DBG("[mode] ignoring stale SLEEP while AUTO wake is pending\n");
    } else {
      setMode(parseMode(c.mode));
    }
  }
  if (c.modeOverrideAck) {
    physicalWakeAutoPending = false;
    prefs.putBool("wake_auto_pending", false);
    DBG("[wake] server acknowledged AUTO mode\n");
  }
  if (c.hasRfid) { String u = c.rfidUid; u.toUpperCase(); if (u != ownerUid) { ownerUid = u; prefs.putString("uid", u); } }
  if (c.hasName) { String n = c.ownerName; if (n.length() && n != ownerName) { ownerName = n; prefs.putString("on", n); lockCtl.setOwnerName(n.c_str()); } }
  if (c.hasPass && String(c.passHash) != ownerPassHash) { ownerPassHash = c.passHash; prefs.putString("ph", ownerPassHash); }
  if (c.hasWifi) {
    bool changed = String(c.staSsid) != staSsid || String(c.staPass) != staPass;
    if (!wifiPrefsSet || changed) {
      staSsid = c.staSsid;
      staPass = c.staPass;
      prefs.putString("sta_ssid", staSsid);
      prefs.putString("sta_pass", staPass);
      wifiPrefsSet = true;
    }
    if (changed) {
      DBG("[wifi] applying dashboard Wi-Fi configuration\n");
      WiFi.disconnect(false, false);
      WiFi.begin(staSsid.c_str(), staPass.c_str());
    }
  }

  if (c.unlockId && c.unlockId != lastUnlockId) {   // one-shot remote unlock (valid 2 min, enforced by server TTL)
    lastUnlockId = c.unlockId;
    if (c.unlockTtl == 0) cloud.ackUnlock(c.unlockId, "EXPIRED");
    else if (currentMode == MODE_MAINTENANCE) cloud.ackUnlock(c.unlockId, "MAINTENANCE");
    else if (lockCtl.trigger("REMOTE", "Door event")) cloud.ackUnlock(c.unlockId, "OK");
    else cloud.ackUnlock(c.unlockId, "BUSY");
  }
  if (c.testId && c.testId != lastTestId) {         // maintenance actuator tests
    lastTestId = c.testId;
    if (currentMode != MODE_MAINTENANCE) { cloud.ackTest(c.testId, "NOT_MAINT"); return; }
    bool ok = true;
    if (!strcmp(c.testTarget, "SOLENOID")) ok = lockCtl.testPulse(1000);
    else if (!strcmp(c.testTarget, "BUZZER")) uno.post("BEEP", "2");
    else if (!strcmp(c.testTarget, "LCD")) uno.post("LCD", "LCD TEST", "0123456789ABCDEF");
    else if (!strcmp(c.testTarget, "TARE")) {
      if (pendingTareTestId) {
        cloud.ackTest(c.testId, "BUSY");
      } else {
        pendingTareTestId = c.testId;
        tareAwaitingSensors = true;
        tareTestStarted = millis();
        uno.post("SENS?");
      }
      return;
    }
    else ok = false;
    cloud.ackTest(c.testId, ok ? "OK" : "FAILED");
  }
}

// ---------------------------------------------------------------- per-mode logic
void rfidTick() {                                   // RFID is polled continuously (AUTO and SLEEP modes)
  String uid;
  if (!rfid.poll(uid)) return;
  DBG("[rfid] scanned %s (registered: %s)\n", uid.c_str(), ownerUid.c_str());
  if (lockedOut()) { rejectLockedOut(); return; }
  bool match = ownerUid.length() && uid == ownerUid;
  if (match && lockCtl.alarmActive()) {              // registered card silences the unauthorized-opening alarm
    failCount = 0;
    DBG("[rfid] MATCH -> alarm silenced\n");
    lockCtl.silenceAlarm("RFID");
    logActivity("Door event", "RFID", "ALARM CLEARED BY OWNER");
    return;
  }
  if (!lockCtl.idle()) {
    DBG("[rfid] ignored: lock busy (reedOpen=%d)\n", reed.isOpen());
    rejectBusy();
    return;
  }
  if (match) {
    failCount = 0;
    DBG("[rfid] MATCH -> unlock\n");
    if (!lockCtl.trigger("RFID", "Retrieval")) rejectBusy();
  } else {
    DBG("[rfid] NOT registered\n");
    uno.post("LCD", "UNREGISTERED", "CARD"); uno.post("BEEPERR");
    registerFail("RFID", "UNREGISTERED CARD");
  }
}
void autoTick() {
  rfidTick();
  if (uno.awake() && millis() - tSens > 2000) {
    tSens = millis();
    uno.post("SENS?");
  }
}
void maintTick() {
  if (millis() - tSens > 2000) { tSens = millis(); uno.post("SENS?"); }   // live sensor panel
}
void sleepTick() { rfidTick(); }                                  // Uno is powered down; ESP32 stays online for WAKE / remote unlock

void pushTelemetry() {
  if (millis() - tTel < 500) return;
  tTel = millis();
  Telemetry t;
  memset(&t, 0, sizeof(t));
  strlcpy(t.mode, modeName(currentMode), sizeof(t.mode));
  t.doorOpen = reed.isOpen(); t.irPresent = lastIr; t.weight = lastWeight; t.weightValid = lastWeightValid;
  t.unoAwake = uno.awake(); t.uptimeS = millis() / 1000;
  t.otpCount = otp.count();
  for (uint8_t i = 0; i < t.otpCount; i++) {
    OtpStatus s = otp.status(i);
    strlcpy(t.otps[i].code, otp.code(i), sizeof(t.otps[i].code));
    strlcpy(t.otps[i].status, s == OTPS_ACTIVE ? "ACTIVE" : s == OTPS_USED ? "USED" : "EXPIRED", sizeof(t.otps[i].status));
    t.otps[i].remaining = otp.remainingMs(i) / 1000;
  }
  if (millis() - tPeriodic >= PERIODIC_LOG_MS) {
    tPeriodic = millis(); periodicFlag = true;
    Serial.printf("[3-min log] mode=%s door=%s ir=%d weight=%.0fg wifi=%d server=%d queued=%u\n", t.mode, t.doorOpen ? "OPEN" : "LOCKED",
                  t.irPresent, t.weight, WiFi.status() == WL_CONNECTED, cloud.serverOk(), cloud.queued());
  }
  t.periodic = periodicFlag; periodicFlag = false;
  cloud.setTelemetry(t);
}

void setup() {
  Serial.begin(115200);
  relay.begin();                                    // relay OFF before anything else
  reed.begin();
  rfid.begin();
  prefs.begin("parcel", false);
  ownerUid = prefs.getString("uid", DEFAULT_OWNER_UID);
  ownerPassHash = prefs.getString("ph", "");
  ownerName = prefs.getString("on", "Owner");
  staSsid = prefs.getString("sta_ssid", STA_SSID);
  staPass = prefs.getString("sta_pass", STA_PASS);
  wifiPrefsSet = prefs.isKey("sta_ssid") && prefs.isKey("sta_pass");
  physicalWakeAutoPending = prefs.getBool("wake_auto_pending", false);
  lockCtl.setOwnerName(ownerName.c_str());
  uno.begin();
  cloud.begin(staSsid.c_str(), staPass.c_str());    // sets WIFI_AP_STA + STA connect + NTP + cloud task
  if (physicalWakeAutoPending) cloud.requestAutoMode();
  portal.begin();                                   // SoftAP + captive portal on 192.168.4.1
  Serial.printf("ParcelBox ESP32 ready (reset reason %d; 1=power-on, 15=BROWNOUT)\n", (int)esp_reset_reason());
}

void loop() {
  reed.update();
  static int lastReed = -1;
  int reedOpen = reed.isOpen();
  if (lastReed != reedOpen) {
    bool doorClosed = lastReed == 1 && reedOpen == 0;
    lastReed = reedOpen;
    DBG("[reed] %s\n", lastReed ? "OPEN (no magnet)" : "CLOSED (magnet)");
    if (doorClosed) rfid.rearmAfterDoorCycle();
  }
  uno.update();
  portal.update();
  lockCtl.update();
  Frame f;
  while (uno.poll(f)) handleFrame(f);
  handleCloud();
  if (physicalWakeAutoPending && currentMode == MODE_SLEEP && lockCtl.idle()) {
    setMode(MODE_AUTO);
  }

  switch (currentMode) {
    case MODE_AUTO:        autoTick();  break;
    case MODE_MAINTENANCE: maintTick(); break;
    case MODE_SLEEP:       sleepTick(); break;
  }
  if (pendingTareTestId && millis() - tareTestStarted > 12000UL) {
    cloud.ackTest(pendingTareTestId, tareAwaitingReply ? "TARE_TIMEOUT" : "SENS_TIMEOUT");
    uno.post("LCD", "MAINT TEST", "TIMED OUT");
    pendingTareTestId = 0;
    tareAwaitingSensors = false;
    tareAwaitingReply = false;
  }

  LockSession s;
  if (lockCtl.takeAlarmStarted(s)) {                // unauthorized opening: log immediately (door may stay open for a while)
    logActivity("Door event", "UNAUTHORIZED", "UNAUTHORIZED OPENING");
  }
  if (lockCtl.takeCompleted(s)) {                   // deposit / retrieval / door-event record
    EventRecord e; memset(&e, 0, sizeof(e));
    strlcpy(e.kind, "activity", sizeof(e.kind)); strlcpy(e.event, s.event, sizeof(e.event)); strlcpy(e.auth, s.auth, sizeof(e.auth));
    strlcpy(e.otp, s.otp, sizeof(e.otp)); strlcpy(e.result, s.result, sizeof(e.result));
    e.openedEpoch = s.openedEpoch; e.closedEpoch = s.closedEpoch; e.openedMs = s.openedMs; e.closedMs = s.closedMs;
    e.weight = s.weight; e.ir = s.ir;
    cloud.pushEvent(e);
    if (s.ir >= 0) { lastWeight = s.weight; lastIr = s.ir == 1; }
  }
  pushTelemetry();
}
