#pragma once
#include <Arduino.h>
#include <MFRC522.h>

class ReedSwitch {            // LOW = CLOSED (magnet), HIGH = OPEN
 public:
  explicit ReedSwitch(uint8_t pin) : _pin(pin) {}
  void begin();
  void update();              // 25 ms debounce
  bool isOpen() const { return _open; }
  bool isClosed() const { return !_open; }
 private:
  uint8_t _pin;
  bool _open = false, _raw = false;
  uint32_t _t = 0;
};

class SolenoidRelay {         // polarity set by RELAY_ACTIVE_LOW in Pins.h (default: active-HIGH)
 public:
  explicit SolenoidRelay(uint8_t pin) : _pin(pin) {}
  void begin();
  void on();
  void off();
  bool isOn() const { return _on; }
 private:
  uint8_t _pin;
  bool _on = false;
};

class RfidReader {            // RC522 on custom SPI pins
 public:
  RfidReader(uint8_t ss, uint8_t rst, uint8_t sck, uint8_t miso, uint8_t mosi);
  void begin();
  bool poll(String& uidHex);  // non-blocking; reactivates halted cards and suppresses repeat reads while held
  void rearmAfterDoorCycle();
 private:
  MFRC522 _rc;
  uint8_t _ss, _sck, _miso, _mosi;
  String _lastUid;
  uint32_t _tPoll = 0, _tLastCardSeen = 0;
  bool _waitForCardRemoval = false;
};
