#pragma once
#include <Arduino.h>
#include "ParcelSensors.h"
#include "CommProtocol.h"

struct LockSession {
  char auth[12], event[14], otp[8], result[24];
  uint32_t openedEpoch, closedEpoch, openedMs, closedMs;
  float weight; int8_t ir;
};

// Non-blocking solenoid / reed-switch state machine.
//  PREBEEP -> (3 beeps) -> UNLOCKED (relay ON, held until reed CLOSED->OPEN or thermal timeout)
//  -> DOOR_OPEN (relay OFF the instant the door opens) -> MEASURE (door closed: HX711 + IR) -> log
class LockController {
 public:
  LockController(ReedSwitch& reed, SolenoidRelay& relay, UnoGateway& uno) : _reed(reed), _relay(relay), _uno(uno) {}
  void update();
  bool idle() const { return _phase == P_IDLE; }
  bool trigger(const char* auth, const char* event, const char* otpCode = "");
  bool testPulse(uint16_t ms);                       // maintenance: short relay pulse
  void onMeasurement(float grams, bool ir);
  bool takeCompleted(LockSession& out);
  void setOwnerName(const char* n);                  // shown on the LCD as "Welcome, <name>"
  bool alarmActive() const { return _alarm; }        // unauthorized door opening in progress
  bool silenceAlarm(const char* auth);               // owner authenticated while door is open: alarm off, session becomes a Retrieval
  bool takeAlarmStarted(LockSession& out);           // one-shot: unauthorized opening just began (log it immediately)
 private:
  void startAlarm(uint32_t now);
  void stopAlarm();
  void welcome();
  enum Phase : uint8_t { P_IDLE, P_PREBEEP, P_UNLOCKED, P_DOOR_OPEN, P_MEASURE, P_TEST };
  void finish(const char* result, bool measured);
  void begin(const char* auth, const char* event, const char* otp);
  const char* viaText() const;
  ReedSwitch& _reed; SolenoidRelay& _relay; UnoGateway& _uno;
  Phase _phase = P_IDLE;
  LockSession _s{}, _done{};
  bool _alarm = false, _alarmEvt = false;
  uint32_t _tAlarm = 0;
  char _owner[17] = "Owner";
  LockSession _alarmRec{};
  bool _haveDone = false, _beepSent = false, _measReq = false, _gotMeas = false, _warned = false;
  uint32_t _tStart = 0, _tBeep = 0, _tRelay = 0, _tClosed = 0, _tWarn = 0, _tCool = 0, _testMs = 0;
  float _mw = 0; bool _mir = false;
};
