#include "CommProtocol.h"

void UnoLink::begin() { _ser.begin(9600); _ser.listen(); _len = 0; _in = false; }
void UnoLink::end()   { _ser.end(); }

void UnoLink::send(const char* cmd, const char* a1, const char* a2, const char* a3) {
  char body[56];
  snprintf(body, sizeof(body), "%s%s%s%s%s%s%s", cmd,
           a1 ? "," : "", a1 ? a1 : "",
           a2 ? "," : "", a2 ? a2 : "",
           a3 ? "," : "", a3 ? a3 : "");
  uint8_t x = 0;
  for (const char* p = body; *p; p++) x ^= (uint8_t)*p;
  char tail[6];
  snprintf(tail, sizeof(tail), "*%02X\n", x);
  _ser.write('$');
  _ser.write((const uint8_t*)body, strlen(body));
  _ser.write((const uint8_t*)tail, strlen(tail));
}

bool UnoLink::poll(Frame& f) {
  while (_ser.available()) {
    char c = _ser.read();
    if (c == '$') { _len = 0; _in = true; continue; }
    if (!_in) continue;
    if (c != '\n' && c != '\r') {
      if (_len < sizeof(_buf) - 1) _buf[_len++] = c; else _in = false;
      continue;
    }
    _in = false;
    _buf[_len] = 0;
    char* star = strrchr(_buf, '*');
    if (!star) return false;
    *star = 0;
    uint8_t x = 0;
    for (const char* p = _buf; *p; p++) x ^= (uint8_t)*p;
    if (x != (uint8_t)strtol(star + 1, nullptr, 16)) { if (_bad < 99) _bad++; return false; }   // bad checksum: drop
    memset(&f, 0, sizeof(f));
    char* save;
    char* tok = strtok_r(_buf, ",", &save);
    if (!tok) return false;
    strncpy(f.cmd, tok, sizeof(f.cmd) - 1);
    while (f.argc < 3 && (tok = strtok_r(nullptr, ",", &save))) strncpy(f.arg[f.argc++], tok, 16);
    if (_good < 99) _good++;
    return true;
  }
  return false;
}
