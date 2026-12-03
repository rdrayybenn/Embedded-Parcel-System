#pragma once
#include <Arduino.h>
#include <Keypad.h>
#include <LiquidCrystal_I2C.h>
#include <HX711.h>
#include <avr/sleep.h>
#include <avr/power.h>

// 4x4 keypad using the Keypad library (same as the verified test sketch).
class Keypad4x4 {
 public:
  Keypad4x4(const uint8_t rows[4], const uint8_t cols[4]);
  void begin();
  char poll();       // returns a key once per press, else 0
  void armWake();    // all rows LOW, D3 pulled up: a column-4 press pulls D3 LOW (INT1 wake)
  void restore();    // after wake: rows back to INPUT_PULLUP for normal scanning
 private:
  uint8_t _r[4], _c[4];
  Keypad _kp;
};

class Display {
 public:
  explicit Display(uint8_t addr);
  void begin();
  void show(const char* l1, const char* l2);   // redraws only changed rows
  void off();
  void on();
 private:
  void draw(uint8_t row, const char* s, char* cache);
  LiquidCrystal_I2C _lcd;
  char _c1[17], _c2[17];
};

class LoadCell {   // HX711, non-blocking averaged measurement, tare offset kept in EEPROM
 public:
  void begin(uint8_t dt, uint8_t sck);
  void startMeasure(uint8_t samples);
  void update();
  bool consumeDone();
  float grams() const { return _grams; }
  bool present() const { return _present; }
  bool tare();
  void powerDown();
  void powerUp();
 private:
  HX711 _hx;
  long _offset = 0, _sum = 0;
  uint8_t _n = 0, _got = 0;
  bool _active = false, _done = false, _present = false;
  bool _initialized = false, _hasOffset = false;
  uint32_t _measureStartedAt = 0;
  float _grams = 0;
};

class IrSensor {
 public:
  explicit IrSensor(uint8_t pin) : _pin(pin) {}
  void begin() { pinMode(_pin, INPUT); }
  bool present() const;
 private:
  uint8_t _pin;
};

class Buzzer {   // active buzzer, millis()-driven patterns
 public:
  explicit Buzzer(uint8_t pin) : _pin(pin) {}
  void begin();
  void beep(uint8_t n, uint16_t onMs = 120, uint16_t offMs = 120);
  void error() { beep(1, 600, 0); }
  void stop();
  void update();
  bool busy() const { return _phases > 0; }
 private:
  uint8_t _pin, _phases = 0;
  bool _level = false;
  uint16_t _on = 0, _off = 0;
  uint32_t _t = 0;
};

enum WakeCause : uint8_t { WAKE_NONE = 0, WAKE_WEB = 1, WAKE_KEY = 2 };

class PowerManager {   // SLEEP_MODE_PWR_DOWN with INT0 (web) + INT1 (keypad col 4) wake
 public:
  void begin();        // parks unused pins
  WakeCause sleepNow();
 private:
  static void isrWeb();
  static void isrKey();
  static volatile uint8_t _cause;
};
