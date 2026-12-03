#include "HX711.h"

const int LOADCELL_DOUT_PIN = A1;
const int LOADCELL_SCK_PIN  = A0;

HX711 scale;
float calibration_factor = 1.0; // Start at 1.0 to read raw tare-adjusted counts

void setup() {
  Serial.begin(9600);
  scale.begin(LOADCELL_DOUT_PIN, LOADCELL_SCK_PIN);

  Serial.println("Remove all weight from the load cell...");
  delay(2000);
  scale.set_scale(calibration_factor);
  scale.tare();
  Serial.println("Tared to 0.");
  Serial.println("Place a known weight (in grams) on the scale, then type its value and press Enter.");
  Serial.println("Send 't' at any time to re-tare to 0.");
}

void loop() {
  if (Serial.available() > 0) {
    String input = Serial.readStringUntil('\n');
    input.trim();

    if (input.equalsIgnoreCase("t")) {
      scale.tare();
      Serial.println(">> Tared to 0.");
    } else if (input.length() > 0) {
      float known_weight = input.toFloat();
      if (known_weight > 0.0) {
        long raw_delta = scale.get_value(10); // Average net reading minus tare offset
        calibration_factor = (float)raw_delta / known_weight;
        scale.set_scale(calibration_factor);

        Serial.print(">> Calculated calibration_factor: ");
        Serial.println(calibration_factor, 4);
      }
    }
  }

  if (scale.is_ready()) {
    float weight = scale.get_units(5);
    Serial.print("Weight: ");
    Serial.print(weight, 2);
    Serial.println(" g");
  }
}