#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <WebServer.h>
#include <DNSServer.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <freertos/FreeRTOS.h>
#include <freertos/queue.h>
#include <freertos/semphr.h>
#include "OtpManager.h"

// ---------------------------------------------------------------- Uno link (UART2 + wake pin)
// Frame: $CMD,a1,a2,a3*HH\n  (HH = XOR of bytes between '$' and '*'). See Uno CommProtocol.h for the command list.
struct Frame { char cmd[12]; char arg[3][28]; uint8_t argc; };

class UnoGateway {
 public:
  UnoGateway(HardwareSerial& ser, uint8_t rx, uint8_t tx, uint8_t wakePin);
  void begin();
  void update();                                   // wake-pulse timing, queue flush, retry
  bool poll(Frame& f);                             // next valid frame (bookkeeping already applied)
  void post(const char* cmd, const char* a1 = nullptr, const char* a2 = nullptr);  // send now, or queue + wake Uno
  void requestWake();                              // non-blocking 20 ms active-LOW pulse on GPIO17 -> Uno INT0
  bool awake() const { return _awake; }
  bool flushed() const { return _awake && _qn == 0; }
 private:
  void sendRaw(const char* body);
  void flush();
  HardwareSerial& _s;
  uint8_t _rx, _tx, _wake;
  bool _awake = false, _pulse = false, _in = false;
  uint32_t _tPulse = 0, _tWakeReq = 0;
  char _q[4][56];
  uint8_t _qn = 0;
  char _buf[96];
  uint8_t _len = 0;
};

// ---------------------------------------------------------------- Rider SoftAP captive portal
class RiderPortal {
 public:
  explicit RiderPortal(OtpManager& otp) : _otp(otp), _web(80) {}
  void begin();
  void update();
  bool consumeGenerated() { bool g = _gen; _gen = false; return g; }
 private:
  bool fromAp();
  void sendOtpJson();
  OtpManager& _otp;
  WebServer _web;
  DNSServer _dns;
  bool _gen = false;
};

// ---------------------------------------------------------------- Cloud client (FreeRTOS task, LittleFS offline queue)
struct OtpView { char code[7]; char status[8]; uint16_t remaining; };
struct Telemetry {
  char mode[12]; bool doorOpen; bool irPresent; float weight; bool weightValid; bool unoAwake; uint32_t uptimeS; bool periodic;
  OtpView otps[5]; uint8_t otpCount;
};
struct EventRecord {
  char kind[8];                     // "activity" | "sleep"
  char event[14], auth[12], otp[8], result[24], reason[8];
  uint32_t openedEpoch, closedEpoch, openedMs, closedMs;
  float weight; int8_t ir;          // ir: 1 yes, 0 no, -1 unknown
  uint32_t sleepStartEpoch, wakeEpoch, durationMs;
};
struct CloudCommands {
  char mode[12];
  bool modeOverrideAck;
  bool hasRfid; char rfidUid[24];
  bool hasPass; char passHash[65];
  bool hasName; char ownerName[20];
  bool hasWifi; char staSsid[33]; char staPass[65];
  uint32_t unlockId; uint16_t unlockTtl;
  uint32_t testId; char testTarget[12];
};

class CloudClient {
 public:
  void begin(const char* ssid, const char* password); // STA connect + NTP + background task (core 0)
  void setTelemetry(const Telemetry& t);
  void requestAutoMode();
  bool pushEvent(const EventRecord& e);
  bool takeCommands(CloudCommands& c);             // true once per fresh sync
  void ackUnlock(uint32_t id, const char* result);
  void ackTest(uint32_t id, const char* result);
  bool serverOk() const { return _serverOk; }
  uint16_t queued() const { return _queued; }
  static uint32_t nowEpoch();                      // 0 until NTP has synced
 private:
  static void taskEntry(void* p);
  void run();
  void doSync();
  void persist(const EventRecord& e);
  void flushQueue();
  void trimQueue();
  bool postJson(const char* path, const String& body, String* resp);
  QueueHandle_t _evq = nullptr;
  SemaphoreHandle_t _mx = nullptr;
  Telemetry _tel{};
  CloudCommands _cmd{};
  bool _cmdFresh = false, _modeOverridePending = false;
  uint32_t _ackUnlockId = 0, _ackTestId = 0;
  char _ackUnlockRes[14] = "", _ackTestRes[14] = "";
  volatile bool _serverOk = false;
  volatile uint16_t _queued = 0;
  uint32_t _tFlushFail = 0;
  WiFiClientSecure _client;
  HTTPClient _http;
};
