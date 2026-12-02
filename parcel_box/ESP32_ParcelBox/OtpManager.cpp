#include "OtpManager.h"
static const uint32_t TTL_MS = 120000UL;

void OtpManager::generateBatch() {
  _tGen = millis();
  for (uint8_t i = 0; i < N; i++) {
    bool dup;
    do {
      snprintf(_e[i].code, sizeof(_e[i].code), "%06lu", (unsigned long)(esp_random() % 1000000UL));
      dup = false;
      for (uint8_t j = 0; j < i; j++) if (!strcmp(_e[i].code, _e[j].code)) dup = true;
    } while (dup);
    _e[i].issued = _tGen;
    _e[i].used = false;
  }
  _have = true;
}
OtpStatus OtpManager::status(uint8_t i) const {
  if (_e[i].used) return OTPS_USED;
  return (millis() - _e[i].issued >= TTL_MS) ? OTPS_EXPIRED : OTPS_ACTIVE;
}
uint32_t OtpManager::remainingMs(uint8_t i) const {
  if (status(i) != OTPS_ACTIVE) return 0;
  return TTL_MS - (millis() - _e[i].issued);
}
uint8_t OtpManager::activeCount() const {
  uint8_t n = 0;
  for (uint8_t i = 0; _have && i < N; i++) if (status(i) == OTPS_ACTIVE) n++;
  return n;
}
OtpResult OtpManager::consume(const char* c) {
  if (!_have) return OTP_INVALID;
  for (uint8_t i = 0; i < N; i++) {
    if (strcmp(_e[i].code, c) != 0) continue;
    OtpStatus s = status(i);
    if (s == OTPS_USED) return OTP_USED;
    if (s == OTPS_EXPIRED) return OTP_EXPIRED;
    _e[i].used = true;                    // single-use: burned immediately
    return OTP_OK;
  }
  return OTP_INVALID;
}
