#include "LockController.h"
#include "Config.h"

static const uint32_t BEEP_WAIT_MS = 1500;         // 2 beeps (480 ms on the Uno) + 1 s pause, then the solenoid fires
static const uint32_t ALARM_MAX_MS = 30000;        // unauthorized-opening alarm hard cap
static const uint32_t BEEP_GIVEUP_MS = 2500;
static const uint32_t SOLENOID_MAX_ON_MS = 15000;  // thermal safety timeout
static const uint32_t COOLDOWN_MS = 3000;
static const uint32_t SETTLE_MS = 700;             // let the door/parcel settle before weighing
static const uint32_t MEAS_TIMEOUT_MS = 5000;
static const uint32_t OPEN_WARN_MS = 60000;

const char* LockController::viaText() const {
  if (!strcmp(_s.auth, "RFID")) return "VIA RFID";
  if (!strcmp(_s.auth, "REMOTE")) return "VIA WEB";
  return "VIA CODE";                                  // rider OTP or owner passcode
}

void LockController::setOwnerName(const char* n) {
  char b[17]; uint8_t j = 0;
  for (; n && *n && j < 16; n++) if (*n >= 32 && *n < 127 && *n != ',' && *n != '$' && *n != '*') b[j++] = *n;
  b[j] = 0;
  strlcpy(_owner, j ? b : "Owner", sizeof(_owner));
}

void LockController::welcome() {                      // riders = "Rider", owner = name set on the dashboard
  const char* who = !strcmp(_s.auth, "OTP") ? "Rider" : _owner;
  char l1[24], l2[17];
  if (strlen(who) <= 7) { snprintf(l1, sizeof(l1), "Welcome, %s", who); strlcpy(l2, "Door unlocked", sizeof(l2)); }
  else { strlcpy(l1, "Welcome,", sizeof(l1)); strlcpy(l2, who, sizeof(l2)); }
  _uno.post("LCD", l1, l2);
}

void LockController::startAlarm(uint32_t now) {
  _alarm = true; _tAlarm = now;
  _alarmRec = _s;
  strlcpy(_alarmRec.event, "Door event", sizeof(_alarmRec.event)); strlcpy(_alarmRec.result, "UNAUTHORIZED OPENING", sizeof(_alarmRec.result));
  _alarmEvt = true;
  _uno.post("ALARM", "30");
  _uno.post("LCD", "UNAUTHORIZED", "DOOR OPENING!");
  DBG("[lock] UNAUTHORIZED door opening -> alarm\n");
}
void LockController::stopAlarm() { if (_alarm) { _alarm = false; _uno.post("ALARM_OFF"); } }
bool LockController::takeAlarmStarted(LockSession& out) { if (!_alarmEvt) return false; out = _alarmRec; _alarmEvt = false; return true; }
bool LockController::silenceAlarm(const char* auth) {
  if (!_alarm || _phase != P_DOOR_OPEN) return false;
  stopAlarm();
  strlcpy(_s.auth, auth, sizeof(_s.auth)); strlcpy(_s.event, "Retrieval", sizeof(_s.event));   // owner took over: logged as a retrieval
  _uno.post("BEEP", "2");
  welcome();
  _tWarn = millis();
  return true;
}

void LockController::begin(const char* auth, const char* event, const char* otp) {
  memset(&_s, 0, sizeof(_s));
  strlcpy(_s.auth, auth, sizeof(_s.auth)); strlcpy(_s.event, event, sizeof(_s.event)); strlcpy(_s.otp, otp, sizeof(_s.otp));
  _s.ir = -1; _beepSent = _measReq = _gotMeas = _warned = false;
}

bool LockController::trigger(const char* auth, const char* event, const char* otpCode) {
  uint32_t now = millis();
  if (_phase != P_IDLE || _reed.isOpen() || now < _tCool) {
    DBG("[lock] trigger REFUSED phase=%d reedOpen=%d cooldown=%d\n", _phase, _reed.isOpen(), now < _tCool);
    return false;
  }
  DBG("[lock] trigger %s\n", auth);
  begin(auth, event, otpCode);
  _uno.post("BUSY");
  _uno.post("LCD", "ACCESS GRANTED", viaText());
  _uno.post("BEEP", "2");
  _tStart = now;
  _phase = P_PREBEEP;
  return true;
}

bool LockController::testPulse(uint16_t ms) {
  if (_phase != P_IDLE || _reed.isOpen() || millis() < _tCool) return false;
  _testMs = ms > 1500 ? 1500 : ms;
  _tRelay = millis();
  _relay.on();
  _phase = P_TEST;
  return true;
}

void LockController::onMeasurement(float g, bool ir) { _mw = g; _mir = ir; _gotMeas = true; }

bool LockController::takeCompleted(LockSession& out) {
  if (!_haveDone) return false;
  out = _done; _haveDone = false;
  return true;
}

void LockController::finish(const char* result, bool measured) {
  strlcpy(_s.result, result, sizeof(_s.result));
  if (measured) { _s.weight = _mw; _s.ir = _mir ? 1 : 0; }
  _done = _s; _haveDone = true;
  _phase = P_IDLE;
  char l1[17], l2[17];
  if (measured) { snprintf(l1, sizeof(l1), "WEIGHT %dg", (int)(_mw + 0.5f)); snprintf(l2, sizeof(l2), "PARCEL: %s", _mir ? "YES" : "NO"); }
  else { strlcpy(l1, result, sizeof(l1)); l2[0] = 0; }
  _uno.post("LCD", l1, l2);
  _uno.post("DONE");
}

void LockController::update() {
  uint32_t now = millis();
  switch (_phase) {
    case P_IDLE:
      if (_reed.isOpen()) {                          // door opened without an unlock: tamper / manual
        begin("UNAUTHORIZED", "Door event", "");
        _s.openedMs = now; _s.openedEpoch = CloudClient::nowEpoch();
        startAlarm(now);                             // buzzer alarm + LCD; logged immediately via takeAlarmStarted()
        _tWarn = now; _phase = P_DOOR_OPEN;
      }
      break;

    case P_PREBEEP:
      if (!_beepSent) {
        if (_uno.flushed() || now - _tStart > BEEP_GIVEUP_MS) { _beepSent = true; _tBeep = now; }
      } else if (now - _tBeep >= BEEP_WAIT_MS) {
        _relay.on(); _tRelay = now;
        DBG("[lock] relay ON (reedOpen=%d)\n", _reed.isOpen());
        welcome();
        _phase = P_UNLOCKED;
      }
      break;

    case P_UNLOCKED:                                 // LATCHING RULE: relay stays ON until reed goes LOW->HIGH
      if (_reed.isOpen()) {
        _relay.off(); _tCool = now + COOLDOWN_MS;
        DBG("[lock] door opened -> relay OFF\n");
        _s.openedMs = now; _s.openedEpoch = CloudClient::nowEpoch();
        _uno.post("LCD", "DOOR OPENED", "Please close it");
        _tWarn = now; _phase = P_DOOR_OPEN;
      } else if (now - _tRelay >= SOLENOID_MAX_ON_MS) {
        DBG("[lock] thermal timeout, door never opened -> relay OFF\n");   // never opened: cut power, avoid coil overheating
        _relay.off(); _tCool = now + COOLDOWN_MS;
        strlcpy(_s.event, "Door event", sizeof(_s.event));
        finish("UNLOCK TIMEOUT", false);
      }
      break;

    case P_DOOR_OPEN:
      if (_alarm && now - _tAlarm >= ALARM_MAX_MS) { DBG("[lock] alarm cap reached\n"); stopAlarm(); _uno.post("LCD", "DOOR STILL OPEN", "Close the door"); }
      if (_reed.isClosed()) {
        stopAlarm();
        _s.closedMs = now; _s.closedEpoch = CloudClient::nowEpoch();
        _tClosed = now; _measReq = false; _gotMeas = false;
        _uno.post("LCD", "MEASURING", "Please wait");
        _phase = P_MEASURE;
      } else if (now - _tWarn >= OPEN_WARN_MS) {
        _tWarn = now;
        if (!_alarm) { _uno.post("BEEP", "2"); _uno.post("LCD", "DOOR OPENED", "Please close it"); }   // reminder + keeps Uno awake
      }
      break;

    case P_MEASURE:
      if (_reed.isOpen()) { _phase = P_DOOR_OPEN; _tWarn = now; break; }   // reopened before weighing
      if (!_measReq && now - _tClosed >= SETTLE_MS) { _uno.post("MEASURE"); _measReq = true; }
      if (_gotMeas) finish("OK", true);
      else if (_measReq && now - _tClosed >= SETTLE_MS + MEAS_TIMEOUT_MS) finish("NO MEASUREMENT", false);
      break;

    case P_TEST:
      if (now - _tRelay >= _testMs) { _relay.off(); _tCool = now + COOLDOWN_MS; _phase = P_IDLE; }
      break;
  }
}
