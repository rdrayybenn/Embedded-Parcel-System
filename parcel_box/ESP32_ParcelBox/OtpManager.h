#pragma once
#include <Arduino.h>

enum OtpResult : uint8_t { OTP_OK, OTP_INVALID, OTP_EXPIRED, OTP_USED };
enum OtpStatus : uint8_t { OTPS_ACTIVE, OTPS_USED, OTPS_EXPIRED };

class OtpManager {   // batch of 5 single-use 6-digit codes, each valid 120 000 ms
 public:
  static const uint8_t N = 5;
  void generateBatch();
  OtpResult consume(const char* code);
  uint8_t count() const { return _have ? N : 0; }
  const char* code(uint8_t i) const { return _e[i].code; }
  OtpStatus status(uint8_t i) const;
  uint32_t remainingMs(uint8_t i) const;
  uint8_t activeCount() const;
  uint32_t lastGeneratedMs() const { return _tGen; }
 private:
  struct Entry { char code[7]; uint32_t issued; bool used; };
  Entry _e[N];
  bool _have = false;
  uint32_t _tGen = 0;
};
