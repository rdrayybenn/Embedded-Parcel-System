#pragma once
#include <Arduino.h>
// ================= ESP32 38-PIN DEVKIT PIN MAP =================
// RESOLVED GPIO15 CONFLICT (must match Uno_ParcelBox/Pins.h):
//   GPIO17 = WAKE pulse to Uno D2 (INT0), idle HIGH, 20 ms active-LOW pulse. (GPIO15 is a strapping pin:
//            it must be HIGH/floating at boot, which the idle-HIGH Uno input satisfies.)
//   GPIO15 = UART2 TX -> Uno D4 (SoftwareSerial RX)
//   GPIO16 = UART2 RX <- Uno D7 through 1k/2k divider (5V -> 3.3V)
const uint8_t PIN_WAKE_UNO = 17;  // GPIO17 = WAKE pulse to Uno D2 (INT0), idle HIGH, 20 ms active-LOW pulse
const uint8_t UART2_TX     = 15;
const uint8_t UART2_RX     = 16;
const uint8_t PIN_RELAY    = 32;
// Relay polarity (from relaylogic.txt): false = ACTIVE-HIGH (HIGH = relay ON). Set true for active-LOW modules.
const bool RELAY_ACTIVE_LOW = false;
const uint8_t PIN_REED     = 35;   // input-only, external 10k pull-up: LOW = closed/magnet, HIGH = open
const uint8_t RFID_SS = 5, RFID_RST = 23, RFID_SCK = 18, RFID_MOSI = 19, RFID_MISO = 21;
