#include "ParcelSensors.h"
#include <SPI.h>

void ReedSwitch::begin() {
  pinMode(_pin, INPUT);       // GPIO35 has no internal pull-up: external 10k to 3.3V
  _raw = _open = (digitalRead(_pin) == HIGH);
  _t = millis();
}
void ReedSwitch::update() {
  bool r = (digitalRead(_pin) == HIGH);
  uint32_t now = millis();
  if (r != _raw) { _raw = r; _t = now; }
  else if (r != _open && now - _t >= 25) _open = r;
}

#include "Pins.h"
static inline uint8_t relayLevel(bool on) { return (on != RELAY_ACTIVE_LOW) ? HIGH : LOW; }
void SolenoidRelay::begin() { digitalWrite(_pin, relayLevel(false)); pinMode(_pin, OUTPUT); digitalWrite(_pin, relayLevel(false)); _on = false; }
void SolenoidRelay::on()  { digitalWrite(_pin, relayLevel(true));  _on = true; }
void SolenoidRelay::off() { digitalWrite(_pin, relayLevel(false)); _on = false; }

RfidReader::RfidReader(uint8_t ss, uint8_t rst, uint8_t sck, uint8_t miso, uint8_t mosi)
  : _rc(ss, rst), _ss(ss), _sck(sck), _miso(miso), _mosi(mosi) {}
void RfidReader::begin() { SPI.begin(_sck, _miso, _mosi, _ss); _rc.PCD_Init(); }
bool RfidReader::poll(String& uidHex) {
  uint32_t now = millis();
  if (now - _tPoll < 100) return false;
  _tPoll = now;
  if (!_rc.PICC_IsNewCardPresent() || !_rc.PICC_ReadCardSerial()) return false;
  char b[3];
  String u;
  for (uint8_t i = 0; i < _rc.uid.size; i++) { snprintf(b, sizeof(b), "%02X", _rc.uid.uidByte[i]); u += b; }
  _rc.PICC_HaltA();
  _rc.PCD_StopCrypto1();
  if (now - _tCard < 1500) return false;
  _tCard = now;
  uidHex = u;
  return true;
}
