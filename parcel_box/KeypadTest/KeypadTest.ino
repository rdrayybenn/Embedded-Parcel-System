// Keypad wiring test for the Uno. Serial Monitor @115200. Press each key and read the output.
const uint8_t rows[4] = {6, 8, 9, 10};
const uint8_t cols[4] = {11, 12, 13, 3};   // col 4 = D3
const char keys[4][4] = {{'1','2','3','A'},{'4','5','6','B'},{'7','8','9','C'},{'*','0','#','D'}};

void releaseRows() { for (uint8_t i = 0; i < 4; i++) pinMode(rows[i], INPUT); }

void setup() {
  Serial.begin(115200);
  for (uint8_t c = 0; c < 4; c++) pinMode(cols[c], INPUT_PULLUP);
  releaseRows();
  delay(300);
  for (uint8_t c = 0; c < 4; c++)
    if (digitalRead(cols[c]) == LOW) { Serial.print("WARNING: column pin D"); Serial.print(cols[c]); Serial.println(" reads LOW with nothing pressed (STUCK LOW)"); }
  Serial.println("Press keys...");
}

void loop() {
  for (uint8_t r = 0; r < 4; r++) {
    releaseRows();
    pinMode(rows[r], OUTPUT);
    digitalWrite(rows[r], LOW);
    delayMicroseconds(20);
    for (uint8_t c = 0; c < 4; c++) {
      if (digitalRead(cols[c]) == LOW) {
        Serial.print("key "); Serial.print(keys[r][c]);
        Serial.print("  row pin D"); Serial.print(rows[r]);
        Serial.print("  col pin D"); Serial.println(cols[c]);
        delay(250);
      }
    }
  }
  releaseRows();
}
