// ===== Uno_ParcelBox.ino : UI + sensor co-processor (5V) =====
// PIN MAP (see Pins.h):  D2=INT0 web wake (from ESP32 GPIO17) | D3=INT1 keypad col 4 | D4=SW-RX (ESP32 GPIO15)
//                        D7=SW-TX (-> 1k/2k divider -> ESP32 GPIO16) | D5 buzzer | A0/A1 HX711 | A2 IR | A4/A5 LCD
#include "Pins.h"
#include "ParcelSensors.h"
#include "CommProtocol.h"

enum SystemMode : uint8_t { MODE_AUTO, MODE_MAINTENANCE, MODE_SLEEP };
enum UiState : uint8_t { UI_IDLE, UI_ENTRY_OTP, UI_ENTRY_OWNER, UI_BUSY, UI_MESSAGE, UI_ALARM };

#define DISABLE_IDLE_SLEEP 0                     // set 1 while testing: Uno never auto-sleeps
static const uint32_t IDLE_SLEEP_MS = 180000UL;   // AUTO: no activity -> power-down
static const uint32_t ENTRY_TIMEOUT_MS = 30000UL;
static const uint32_t MSG_MS = 2500UL;
static const uint32_t VERDICT_TIMEOUT_MS = 4000UL;
static const uint32_t BUSY_MAX_MS = 240000UL;
static const uint32_t ALARM_FAILSAFE_MS = 35000UL;   // Uno silences itself even if the ESP32 never sends ALARM_OFF (ESP32 cap is 30 s)

SystemMode currentMode = MODE_AUTO;
UiState ui = UI_IDLE;

Keypad4x4 keypad(KP_ROWS, KP_COLS);
Display lcd(LCD_ADDR);
LoadCell loadCell;
IrSensor irSensor(PIN_IR);
Buzzer buzzer(PIN_BUZZER);
PowerManager power;
UnoLink espLink(PIN_SS_RX, PIN_SS_TX);

char entry[7];
uint8_t entryLen = 0;
char apSsid[17] = "ParcelBox-AP";
uint32_t lastActivity = 0, msgUntil = 0, busySince = 0, verdictAt = 0, sleepAt = 0;
bool awaitingVerdict = false, sleepRequested = false, alarm = false;
uint32_t alarmUntil = 0;
char measureReply = 0;   // 'M' = MEAS (event), 'S' = SENS (maintenance)

void showHome() { lcd.show("Connect WiFi AP", apSsid); }

// Back to the resting screen: the alarm screen while an unauthorized opening is active, otherwise the home screen.
void showIdle() {
  if (alarm) { ui = UI_ALARM; lcd.show("UNAUTHORIZED", "DOOR OPENING!"); }
  else { ui = UI_IDLE; showHome(); }
}

void startAlarm() { alarm = true; alarmUntil = millis() + ALARM_FAILSAFE_MS; sleepRequested = false; awaitingVerdict = false; entryLen = 0; ui = UI_ALARM; lastActivity = millis(); }
void stopAlarm()  { if (!alarm) return; alarm = false; buzzer.stop(); ui = UI_BUSY; busySince = millis(); }   // ESP32 keeps the door-status text on screen

void showEntry() {
  char l2[8];
  for (uint8_t i = 0; i < entryLen; i++) l2[i] = (ui == UI_ENTRY_OWNER) ? '*' : entry[i];
  l2[entryLen] = 0;
  lcd.show(ui == UI_ENTRY_OWNER ? "OWNER CODE/CARD" : "ENTER OTP:", l2);
}

void toMessage(const char* l1, const char* l2) {
  lcd.show(l1, l2);
  ui = UI_MESSAGE;
  msgUntil = millis() + MSG_MS;
  entryLen = 0;
}

void applyMode(char c) {
  lastActivity = millis();
  if (c == 'S') { currentMode = MODE_SLEEP; sleepAt = millis() + 500; lcd.show("SLEEP MODE", ""); }
  else if (c == 'M') { currentMode = MODE_MAINTENANCE; lcd.show("MAINTENANCE", "MODE"); }
  else { currentMode = MODE_AUTO; ui = UI_IDLE; showHome(); }
}

void goToSleep() {
  espLink.send("SLEEPING");
  espLink.end();
  lcd.off();
  loadCell.powerDown();
  buzzer.stop();
  keypad.armWake();
  WakeCause c = power.sleepNow();          // ---- blocks here in SLEEP_MODE_PWR_DOWN ----
  sleepRequested = false;
  keypad.restore();
  lcd.on();
  loadCell.powerUp();
  espLink.begin();
  espLink.send("AWAKE", c == WAKE_WEB ? "WEB" : "KEY");
  lastActivity = millis();
  sleepAt = lastActivity + 3000UL;
  ui = UI_IDLE;
  if (c == WAKE_KEY) { espLink.send("WAKEKEY"); showHome(); }
  else lcd.show("REMOTE WAKE", "");
}

void submitEntry() {
  entry[entryLen] = 0;
  espLink.send(ui == UI_ENTRY_OWNER ? "PASS" : "OTP", entry);
  awaitingVerdict = true;
  verdictAt = millis();
  lcd.show("VERIFYING...", "");
  ui = UI_BUSY;
  busySince = millis();
}

void onKey(char k) {
  lastActivity = millis();
  if (sleepRequested || ui == UI_BUSY) return;
  if (k == '#' && !alarm) {                          // manual sleep key (wake again with A/B/C/D); disabled during an alarm
    lcd.show("GOING TO SLEEP", "Press A-D to wake");
    sleepRequested = true;
    sleepAt = millis() + 1200UL;
    entryLen = 0;
    return;
  }
  if (ui == UI_MESSAGE) ui = UI_IDLE;
  if (k == '*') { ui = UI_ENTRY_OWNER; entryLen = 0; showEntry(); return; }
  if (k == 'D') { entryLen = 0; showIdle(); return; }                  // cancel
  if (k >= '0' && k <= '9') {
    if (ui == UI_IDLE || ui == UI_ALARM) { ui = UI_ENTRY_OTP; entryLen = 0; }
    if (entryLen < 6) entry[entryLen++] = k;
    showEntry();
    if (entryLen == 6) submitEntry();
  }                                                                        // A,B,C: wake keys only
}

void handleFrame(const Frame& f) {
  uint32_t now = millis();
  if (!strcmp(f.cmd, "BEEP")) buzzer.beep(atoi(f.arg[0]));
  else if (!strcmp(f.cmd, "BEEPERR")) buzzer.error();
  else if (!strcmp(f.cmd, "LCD")) {
    lcd.show(f.arg[0], f.arg[1]);
    if (ui == UI_BUSY) busySince = now;                // door-status screens stay up while the ESP32 keeps updating
    else if (ui != UI_ALARM) { ui = UI_MESSAGE; msgUntil = now + MSG_MS; }
  }
  else if (!strcmp(f.cmd, "ALARM")) startAlarm();
  else if (!strcmp(f.cmd, "ALARM_OFF")) stopAlarm();
  else if (!strcmp(f.cmd, "PORTAL")) { strncpy(apSsid, f.arg[0], 16); if (ui == UI_IDLE) showHome(); }
  else if (!strcmp(f.cmd, "OTP_OK") || !strcmp(f.cmd, "PASS_OK")) { awaitingVerdict = false; ui = UI_BUSY; busySince = now; lcd.show("ACCESS GRANTED", "Please wait..."); }   // alarm (if any) is cleared by ALARM_OFF
  else if (!strcmp(f.cmd, "OTP_BAD")) { awaitingVerdict = false; buzzer.error(); toMessage("INVALID OTP", ""); }
  else if (!strcmp(f.cmd, "PASS_BAD")) { awaitingVerdict = false; buzzer.error(); toMessage("WRONG PASSCODE", ""); }
  else if (!strcmp(f.cmd, "BUSY")) { ui = UI_BUSY; busySince = now; entryLen = 0; sleepRequested = false; }
  else if (!strcmp(f.cmd, "DONE")) { awaitingVerdict = false; ui = UI_MESSAGE; msgUntil = now + MSG_MS; entryLen = 0; sleepAt = now + 2000UL; }
  else if (!strcmp(f.cmd, "MEASURE")) { loadCell.startMeasure(5); measureReply = 'M'; }
  else if (!strcmp(f.cmd, "SENS?")) { if (measureReply == 0) { loadCell.startMeasure(3); measureReply = 'S'; } }
  else if (!strcmp(f.cmd, "TARE")) {
    lcd.show("RE-TARING", "LOAD CELL...");
    ui = UI_MESSAGE;
    bool success = loadCell.tare();
    lcd.show(success ? "TARE COMPLETE" : "TARE FAILED", success ? "Load cell ready" : "Check HX711");
    msgUntil = millis() + MSG_MS;
    espLink.send("TARED", success ? "OK" : "FAILED");
  }
  else if (!strcmp(f.cmd, "MODE")) applyMode(f.arg[0][0]);
  else if (!strcmp(f.cmd, "PING")) espLink.send("PONG");
}

void servicesTick() {
  if (alarm) {                                          // non-blocking alarm pattern, repeats until ALARM_OFF / door closed / cap
    if (millis() >= alarmUntil) { alarm = false; buzzer.stop(); showIdle(); }
    else if (!buzzer.busy()) buzzer.beep(3, 150, 100);
  }
  buzzer.update();
  loadCell.update();
  Frame f;
  while (espLink.poll(f)) handleFrame(f);
  if (loadCell.consumeDone() && measureReply) {
    char g[12];
    ltoa(lround(loadCell.grams()), g, 10);
    espLink.send(measureReply == 'S' ? "SENS" : "MEAS", g, irSensor.present() ? "1" : "0",
                 loadCell.present() ? "OK" : "ERR");
    measureReply = 0;
  }
}

void autoTick() {
  uint32_t now = millis();
  char k = keypad.poll();
  if (k) onKey(k);
  if (awaitingVerdict && now - verdictAt > VERDICT_TIMEOUT_MS) { awaitingVerdict = false; buzzer.error(); { char d[17]; snprintf(d, sizeof(d), "rx%u bad%u", espLink.good(), espLink.bad()); toMessage("NO RESPONSE", d); } }
  if (ui == UI_BUSY && now - busySince > BUSY_MAX_MS) showIdle();
  if (!sleepRequested && ui == UI_MESSAGE && now >= msgUntil) showIdle();
  if ((ui == UI_ENTRY_OTP || ui == UI_ENTRY_OWNER) && now - lastActivity > ENTRY_TIMEOUT_MS) { entryLen = 0; showIdle(); }
  #if !DISABLE_IDLE_SLEEP
  if (sleepRequested && !buzzer.busy() && now >= sleepAt) goToSleep();                          // "#" key
  else if (ui != UI_BUSY && !alarm && !buzzer.busy() && now - lastActivity > IDLE_SLEEP_MS) goToSleep();  // long idle only
#endif
}

void maintTick() {          // ESP32 drives tests; Uno echoes keys for keypad check
  char k = keypad.poll();
  if (k) { char b[3] = {k, 0, 0}; lcd.show("MAINT KEY:", b); buzzer.beep(1, 40, 0); }
}

void sleepTick() {          // dashboard SLEEP mode: stay down unless a remote unlock/keypad wake is being served
  char k = keypad.poll();
  if (k) sleepAt = millis() + 3000UL;
  if (ui != UI_BUSY && !alarm && !buzzer.busy() && millis() >= sleepAt) goToSleep();
}

void setup() {
  buzzer.begin();
  irSensor.begin();
  keypad.begin();
  power.begin();
  lcd.begin();
  lcd.show("PARCEL BOX", "Starting...");
  loadCell.begin(PIN_HX_DT, PIN_HX_SCK);
  espLink.begin();
  espLink.send("AWAKE", "BOOT");
  lastActivity = millis();
  showHome();
}

void loop() {
  servicesTick();
  switch (currentMode) {
    case MODE_AUTO:        autoTick();  break;
    case MODE_MAINTENANCE: maintTick(); break;
    case MODE_SLEEP:       sleepTick(); break;
  }
}
