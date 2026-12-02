#pragma once
#include <Arduino.h>
// ===================== ARDUINO UNO PIN MAP =====================
// RESOLVED GPIO15 CONFLICT (must match ESP32_ParcelBox/Pins.h):
//   ESP32 GPIO15 (wake, active-LOW pulse)  -> Uno D2 (INT0)
//   ESP32 GPIO17 (UART2 TX, 3.3V)          -> Uno D4 (SoftwareSerial RX)
//   Uno D7 (SoftwareSerial TX, 5V) -> 1k -> node -> ESP32 GPIO16 (UART2 RX); node -> 2k -> GND
const uint8_t PIN_WAKE_WEB = 2;    // INT0
const uint8_t PIN_WAKE_KEY = 3;    // INT1 = keypad column 4
const uint8_t PIN_SS_RX    = 4;
const uint8_t PIN_BUZZER   = 5;
const uint8_t PIN_SS_TX    = 7;
const uint8_t KP_ROWS[4]   = {6, 8, 9, 10};
const uint8_t KP_COLS[4]   = {11, 12, 13, 3};   // col 4 = D3 (A,B,C,D keys, wake column)
const uint8_t PIN_HX_DT    = A1;
const uint8_t PIN_HX_SCK   = A0;
const uint8_t PIN_IR       = A2;
const uint8_t LCD_ADDR     = 0x27; // SDA=A4, SCL=A5
#define IR_ACTIVE_LOW 1            // most IR obstacle modules output LOW when an object is detected
#define LOADCELL_SCALE 420.0f      // raw counts per gram: CALIBRATE with a known weight
