#pragma once
#include <Arduino.h>
#include <SoftwareSerial.h>

// Frame:  $CMD,arg1,arg2,arg3*HH\n   (HH = XOR of every byte between '$' and '*', hex)
// Uno -> ESP32: AWAKE,reason | SLEEPING | WAKEKEY | OTP,code | PASS,code | MEAS,grams,ir,valid | SENS,grams,ir,valid | TARED,OK|FAILED | PONG
// ESP32 -> Uno: BEEP,n | BEEPERR | LCD,l1,l2 | PORTAL,ssid | OTP_OK | OTP_BAD | PASS_OK | PASS_BAD |
//               BUSY | DONE | MEASURE | SENS? | TARE | MODE,A/M/S | PING
struct Frame {
  char cmd[10];
  char arg[3][17];
  uint8_t argc;
};

class UnoLink {
 public:
  UnoLink(uint8_t rxPin, uint8_t txPin) : _ser(rxPin, txPin), _len(0), _in(false) {}
  void begin();
  void end();                      // detaches pin-change IRQ before power-down
  bool poll(Frame& out);           // non-blocking
  void send(const char* cmd, const char* a1 = nullptr, const char* a2 = nullptr, const char* a3 = nullptr);
  uint8_t good() const { return _good; }   // frames received OK (diagnostics)
  uint8_t bad() const { return _bad; }     // frames dropped for bad checksum
 private:
  uint8_t _good = 0, _bad = 0;
  SoftwareSerial _ser;
  char _buf[56];
  uint8_t _len;
  bool _in;
};
