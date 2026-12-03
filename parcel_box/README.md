# IoT Smart Parcel-Receiving Box — firmware + backend (CpE 414)

```
Uno_ParcelBox/     Uno_ParcelBox.ino, ParcelSensors.h/.cpp, CommProtocol.h/.cpp, Pins.h
ESP32_ParcelBox/   ESP32_ParcelBox.ino, ParcelSensors.h/.cpp, CommProtocol.h/.cpp,
                   OtpManager.h/.cpp, LockController.h/.cpp, Pins.h, Config.h
backend/           parcel-api.js (Express router), server.example.js, dashboard-additions.js
```

## Arduino libraries
Uno: `LiquidCrystal_I2C`, `HX711` (bogde). ESP32: `MFRC522`, `ArduinoJson` v7 (WebServer, DNSServer, LittleFS, Preferences are in the core).
Edit `ESP32_ParcelBox/Config.h` (Wi-Fi, `DEVICE_KEY`) before flashing. Backend: `npm i express`, set `DEVICE_KEY` env var equal to Config.h.

## ESP32-to-Uno signal wiring
GPIO17 = wake pulse to Uno D2 (INT0) · GPIO15 = UART2 TX → Uno D4 · GPIO16 = UART2 RX ← Uno D7 via 1k/2k divider.

## Behaviour decisions
- ESP32 owns all security state (OTPs, RFID UID, passcode hash). Uno only does UI/sensors and forwards keypad entries as `OTP,xxxxxx` / `PASS,xxxxxx` frames (`$CMD,a,b*XX\n`, XOR checksum).
- Rider OTPs are 6 digits (batch of 5, 120 000 ms TTL, burned on first use). Owner presses `*` then 6 digits. Keys A–D (column 4) wake the Uno; `D` cancels entry.
- The rider SoftAP remains password-protected because its captive portal can issue unlock OTPs. Wildcard DNS and HTTP redirects take connected clients to the portal; phones normally show their captive-network sign-in prompt automatically.
- RFID polling uses WUPA to reactivate halted cards. Repeated reads of a card still in range are suppressed; presenting it again after it has left the reader field can trigger another scan.
- Lock FSM (`LockController`): 2 beeps + 1 s pause → relay ON → "Welcome, <name>" → held until reed goes LOW→HIGH (or 15 s thermal timeout) → relay OFF the instant the door opens → on close, 700 ms settle, then HX711 + IR measured and the event logged. A door opened with no unlock sounds an alarm (30 s cap, silenced by closing the door or an owner card/passcode), shows UNAUTHORIZED DOOR OPENING and is logged as a `Door event` (`UNAUTHORIZED`).
- Events: OTP → `Deposit`; RFID/passcode → `Retrieval`; remote unlock and tamper → `Door event`. Unknown RFID, bad OTP/passcode are logged as `Door event` with a result; 5 failures lock the keypad/RFID for 30 s.
- Uno auto-sleeps after 30 s idle in AUTO. Dashboard `SLEEP` mode keeps it down until `AUTO` (= remote wake) or a remote unlock. Every sleep/wake is logged with duration.
- Offline: events go to LittleFS (`/queue.jsonl`, 300 max) and are flushed 5 at a time once the server answers. Network I/O runs in a FreeRTOS task, so HTTP never blocks the lock FSM. No `delay()` anywhere in the firmware.
- Owner passcode: dashboard stores/sends `sha256("pareceive|" + passcode)`; the ESP32 compares hashes and keeps them in NVS, so retrieval works offline.

## Not verified / you must check
- **Nothing was compiled or run on hardware.** The backend was smoke-tested (sync, events, CSV, unlock, bad key). Expect to fix a compile error or two.
- I did not have `relaylogic.txt`, `reedswitchlogic.txt`, `rfid.txt` or the dashboard screenshot — I followed the logic described in your prompt. Compare against those files, and map `dashboard-additions.js` element ids to your real markup.
- Calibrate `LOADCELL_SCALE` (Pins.h) with a known weight; the tare offset is saved in EEPROM (use Maintenance → TARE with the box empty). Set `IR_ACTIVE_LOW` to match your IR module.
- **Security gap in the spec:** anyone in range of the AP can generate OTPs and open the box. I rate-limit (1 batch/15 s) and serve the portal on the AP side only, but you should give the AP password only to riders, or require the rider to confirm a tracking number.
- TLS uses `setInsecure()`; pin the Cloudflare root CA for production. `requireOwner` in the backend is a pass-through placeholder — plug in your real login.
- PDF export is left to the client (print stylesheet or jsPDF); CSV export is server-side.
