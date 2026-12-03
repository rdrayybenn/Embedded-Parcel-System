#include "ParcelSensors.h"
#include "Pins.h"
#include <EEPROM.h>
#include <Wire.h>

static char KEYMAP[4][4] = {
  {'1','2','3','A'}, {'4','5','6','B'}, {'7','8','9','C'}, {'*','0','#','D'}};

// ---------------- Keypad4x4 ----------------
Keypad4x4::Keypad4x4(const uint8_t rows[4], const uint8_t cols[4]) : _kp(makeKeymap(KEYMAP), _r, _c, 4, 4) {
  for (uint8_t i = 0; i < 4; i++) { _r[i] = rows[i]; _c[i] = cols[i]; }
}
void Keypad4x4::begin() { _kp.setDebounceTime(20); }
char Keypad4x4::poll() { return _kp.getKey(); }       // NO_KEY == 0
void Keypad4x4::armWake() {
  for (uint8_t i = 0; i < 4; i++) { pinMode(_r[i], OUTPUT); digitalWrite(_r[i], LOW); }
  pinMode(_c[3], INPUT_PULLUP);                       // D3 = INT1
}
void Keypad4x4::restore() { for (uint8_t i = 0; i < 4; i++) pinMode(_r[i], INPUT_PULLUP); }

// ---------------- Display ----------------
Display::Display(uint8_t addr) : _lcd(addr, 16, 2) { _c1[0] = _c2[0] = 0; }
void Display::begin() { _lcd.init(); _lcd.backlight(); _c1[0] = _c2[0] = 0; }
void Display::draw(uint8_t row, const char* s, char* cache) {
  char buf[17];
  uint8_t i = 0;
  for (; i < 16 && s && s[i]; i++) buf[i] = s[i];
  for (; i < 16; i++) buf[i] = ' ';
  buf[16] = 0;
  if (strcmp(buf, cache) == 0) return;
  strcpy(cache, buf);
  _lcd.setCursor(0, row);
  _lcd.print(buf);
}
void Display::show(const char* l1, const char* l2) { draw(0, l1, _c1); draw(1, l2, _c2); }
void Display::off() { _lcd.noBacklight(); _lcd.noDisplay(); }
void Display::on()  { Wire.begin(); _lcd.init(); _lcd.display(); _lcd.backlight(); _c1[0] = _c2[0] = 0; }

// ---------------- LoadCell ----------------
void LoadCell::begin(uint8_t dt, uint8_t sck) {
  _hx.begin(dt, sck);
  _initialized = true;
  _present = _hx.wait_ready_timeout(1500);
  if (EEPROM.read(0) == 0xA5) {
    EEPROM.get(1, _offset);
    _hasOffset = true;
  } else if (_present) {
    tare();
  }
}
bool LoadCell::tare() {                       // blocking (~1 s): only at boot or via dashboard/maintenance
  if (!_initialized || !_hx.wait_ready_timeout(1000)) {
    _present = false;
    return false;
  }
  _present = true;
  _offset = _hx.read_average(10);
  EEPROM.update(0, 0xA5);
  EEPROM.put(1, _offset);
  _hasOffset = true;
  return true;
}
void LoadCell::startMeasure(uint8_t samples) {
  _n = samples ? samples : 1;
  _got = 0;
  _sum = 0;
  _active = true;
  _done = false;
  _measureStartedAt = millis();
}
void LoadCell::update() {
  if (!_active) return;
  if (!_hx.is_ready()) {
    if (millis() - _measureStartedAt > 3000UL) {
      _present = false;
      _active = false;
      _done = true;
    }
    return;
  }
  _present = true;
  if (!_hasOffset) {
    tare();
    _present = false;
    _grams = 0;
    _active = false;
    _done = true;
    return;
  }
  _sum += _hx.read();
  if (++_got >= _n) {
    _grams = (float)(_sum / _n - _offset) / LOADCELL_SCALE;
    if (_grams < 0) _grams = 0;
    _active = false; _done = true;
  }
}
bool LoadCell::consumeDone() { bool d = _done; _done = false; return d; }
void LoadCell::powerDown() { if (_initialized) _hx.power_down(); }
void LoadCell::powerUp()   { if (_initialized) _hx.power_up(); }

// ---------------- IrSensor ----------------
bool IrSensor::present() const {
  bool v = digitalRead(_pin);
  return IR_ACTIVE_LOW ? !v : v;
}

// ---------------- Buzzer ----------------
void Buzzer::begin() { pinMode(_pin, OUTPUT); digitalWrite(_pin, LOW); }
void Buzzer::beep(uint8_t n, uint16_t onMs, uint16_t offMs) {
  if (!n) return;
  _on = onMs; _off = offMs; _phases = n * 2; _level = true;
  digitalWrite(_pin, HIGH); _t = millis();
}
void Buzzer::stop() { _phases = 0; _level = false; digitalWrite(_pin, LOW); }
void Buzzer::update() {
  if (!_phases) return;
  uint32_t now = millis();
  if (now - _t < (_level ? _on : _off)) return;
  if (--_phases == 0) { _level = false; digitalWrite(_pin, LOW); return; }
  _level = !_level;
  digitalWrite(_pin, _level ? HIGH : LOW);
  _t = now;
}

// ---------------- PowerManager ----------------
volatile uint8_t PowerManager::_cause = WAKE_NONE;
void PowerManager::isrWeb() { detachInterrupt(digitalPinToInterrupt(PIN_WAKE_WEB)); _cause = WAKE_WEB; }
void PowerManager::isrKey() { detachInterrupt(digitalPinToInterrupt(PIN_WAKE_KEY)); if (!_cause) _cause = WAKE_KEY; }

void PowerManager::begin() {
  pinMode(PIN_WAKE_WEB, INPUT);                // driven by ESP32 (idle HIGH)
  pinMode(A3, OUTPUT); digitalWrite(A3, LOW);  // unused pin parked
}
WakeCause PowerManager::sleepNow() {
  _cause = WAKE_NONE;
  set_sleep_mode(SLEEP_MODE_PWR_DOWN);
  ADCSRA &= ~_BV(ADEN);                        // ADC off
  noInterrupts();
  attachInterrupt(digitalPinToInterrupt(PIN_WAKE_WEB), isrWeb, LOW);
  attachInterrupt(digitalPinToInterrupt(PIN_WAKE_KEY), isrKey, LOW);
  if (_cause == WAKE_NONE) {
    power_all_disable();
    sleep_enable();
    sleep_bod_disable();                       // immediately before sleep_cpu()
    interrupts();
    sleep_cpu();
    sleep_disable();
    power_all_enable();
  } else {
    interrupts();
  }
  detachInterrupt(digitalPinToInterrupt(PIN_WAKE_WEB));
  detachInterrupt(digitalPinToInterrupt(PIN_WAKE_KEY));
  ADCSRA |= _BV(ADEN);
  return (WakeCause)_cause;
}
