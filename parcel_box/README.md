# IoT Smart Parcel-Receiving Box — firmware + backend (CpE 414)

```
Uno_ParcelBox/     Uno_ParcelBox.ino, ParcelSensors.h/.cpp, CommProtocol.h/.cpp, Pins.h
ESP32_ParcelBox/   ESP32_ParcelBox.ino, ParcelSensors.h/.cpp, CommProtocol.h/.cpp,
                   OtpManager.h/.cpp, LockController.h/.cpp, Pins.h, Config.h
backend/           parcel-api.js (Express router), server.example.js, dashboard-additions.js
```

## Arduino libraries
Uno: `LiquidCrystal_I2C`, `HX711` (bogde). ESP32: `MFRC522`, `ArduinoJson` v7 (WebServer, DNSServer, LittleFS, Preferences are in the core).
Edit `ESP32_ParcelBox/Config.h` (Wi-Fi, `DEVICE_KEY`, `PASS_SALT`) before flashing. Install backend dependencies with `npm install` from the repository root.

## Firebase RTDB and dashboard
The root Express app hosts the ESP32-compatible `/api/device/sync` and `/api/device/events` routes and the owner dashboard. Firebase RTDB stores box state, event history, and device configuration/commands. SQLite remains in use for dashboard accounts and profiles. Full dashboard and control access requires an account whose registered RFID UID matches the box's configured owner UID; other visitors can only view the static public information pages.

From the repository root, install dependencies and start the app with `npm install` and `npm start`. The default local address is `http://127.0.0.1:8080`; configure the Cloudflare Tunnel to forward to that address. The ESP32 `SERVER_BASE` should be the public HTTPS origin, without an `/api` suffix. The dashboard Preferences form can update `STA_SSID` and `STA_PASS`; the ESP32 receives them through its authenticated sync and persists them in `Preferences` before reconnecting.

Add these values to the root `.env` file (the Firebase URL is already included if `server.js` creates a new `.env`):

```text
FIREBASE_DATABASE_URL=https://pareceive-77795-default-rtdb.asia-southeast1.firebasedatabase.app
GOOGLE_APPLICATION_CREDENTIALS=C:\secure\firebase-service-account.json
DEVICE_KEY=<same private key configured in ESP32 Config.h>
PASS_SALT=<same private salt configured in ESP32 Config.h>
OWNER_SETUP_TOKEN=<long random one-time owner setup token>
```

Keep the service-account JSON outside the repository and never put its contents in firmware or browser code. Keep `.env` private. Since the dashboard reads through Express, RTDB rules can deny direct client access:

Use the token only for the first owner registration at `/register`, together with the owner's RFID UID. For an existing account without an enrolled UID, sign in and open `/owner-setup` to claim owner access with the token and UID. The first successful setup closes public registration automatically; do not reopen public signups. After owner setup, remove `OWNER_SETUP_TOKEN` from `.env` and restart the backend. The dashboard's Auto, Maintenance, and Sleep/Wake controls require owner access. Maintenance samples the IR/load-cell readings and re-tares the load cell, reporting the tare result.

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "devices": {
      "$device": {
        "events": {
          ".indexOn": ["timestamp"]
        }
      }
    }
  }
}
```

The Admin SDK accesses RTDB, while the Express API enforces device-key and signed-in-owner authentication.

Data is stored below `devices/<DEVICE_ID>/`: `state` holds the latest sync, `events` and `sleep` hold event records, and `config` holds settings and one-shot commands. Event records use a deterministic ID so a retried offline event does not create another copy. The dashboard queries the newest 5,000 events; older records remain in RTDB. The current ESP32 sync protocol accepts one owner RFID UID. The dashboard reads box data through the Express API; it does not connect directly to Firebase.

## ESP32-to-Uno signal wiring
GPIO17 = wake pulse to Uno D2 (INT0) · GPIO15 = UART2 TX → Uno D4 · GPIO16 = UART2 RX ← Uno D7 via 1k/2k divider.

## HX711 calibration
Use the separate `HX711Calibration/HX711Calibration.ino` sketch on the Uno with DT=A1 and SCK=A0. Open Serial Monitor at 9600 baud with Newline selected, remove all weight and send `t` to capture tare. Place a known weight on the scale, then send its mass in grams (for example, `500`). Copy the reported signed factor into `Uno_ParcelBox/Pins.h` as `LOADCELL_SCALE`, then upload the normal Uno firmware. The ESP32 requests a sample every two seconds while the Uno is awake in AUTO or MAINTENANCE; the dashboard shows a dash instead of a false zero if the HX711 does not provide a valid sample. Re-tare with the box empty from the Maintenance control.

## Behaviour decisions
- ESP32 owns all security state (OTPs, RFID UID, passcode hash). Uno only does UI/sensors and forwards keypad entries as `OTP,xxxxxx` / `PASS,xxxxxx` frames (`$CMD,a,b*XX\n`, XOR checksum).
- Rider OTPs are 6 digits (batch of 5, 120 000 ms TTL, burned on first use). Owner presses `*` then 6 digits. Keys A–D (column 4) wake the Uno; `D` cancels entry.
- The rider SoftAP remains password-protected because its captive portal can issue unlock OTPs. Wildcard DNS and HTTP redirects take connected clients to the portal; phones normally show their captive-network sign-in prompt automatically.
- RFID polling uses WUPA to reactivate halted cards. The RC522 is reinitialized when the reed switch reports the door closing; the card must leave the reader field before another tap is accepted. Scans during a busy lock cycle show `SYSTEM BUSY`.
- Lock FSM (`LockController`): 2 beeps + 1 s pause → relay ON → "Welcome, <name>" → held until reed goes LOW→HIGH (or 15 s thermal timeout) → relay OFF the instant the door opens → on close, 700 ms settle, then HX711 + IR measured and the event logged. A door opened with no unlock sounds an alarm (30 s cap, silenced by closing the door or an owner card/passcode), shows UNAUTHORIZED DOOR OPENING and is logged as a `Door event` (`UNAUTHORIZED`).
- Events: OTP → `Deposit`; RFID/passcode → `Retrieval`; remote unlock and tamper → `Door event`. Unknown RFID, bad OTP/passcode are logged as `Door event` with a result; the dashboard labels unknown RFID as `RFID Unrecognized` and successful RFID retrieval as `Successfully unlocked`. Five failures lock the keypad/RFID for 30 s.
- Uno auto-sleeps after 30 s idle in AUTO. Dashboard `SLEEP` mode keeps it down until `AUTO` (= remote wake) or a remote unlock. Every sleep/wake is logged with duration.
- Offline: events go to LittleFS (`/queue.jsonl`, 300 max) and are flushed 5 at a time once the server answers. Network I/O runs in a FreeRTOS task, so HTTP never blocks the lock FSM. No `delay()` anywhere in the firmware.
- Owner passcode: the authenticated `/api/passcode` endpoint stores `sha256(PASS_SALT + passcode)`; the ESP32 compares hashes and keeps them in NVS, so retrieval works offline. The backend `PASS_SALT` must match `ESP32_ParcelBox/Config.h`.

## Not verified / you must check
- The Firebase RTDB integration has not been tested against your live Firebase project or physical hardware. Verify a device sync, event upload, dashboard refresh, and remote unlock after setting the local environment values.
- I did not have `relaylogic.txt`, `reedswitchlogic.txt`, `rfid.txt` or the dashboard screenshot — I followed the logic described in your prompt. Compare against those files, and map `dashboard-additions.js` element ids to your real markup.
- Calibrate `LOADCELL_SCALE` (Pins.h) with a known weight; the tare offset is saved in EEPROM (use Maintenance → TARE with the box empty). Set `IR_ACTIVE_LOW` to match your IR module.
- **Security gap in the spec:** anyone in range of the AP can generate OTPs and open the box. I rate-limit (1 batch/15 s) and serve the portal on the AP side only, but you should give the AP password only to riders, or require the rider to confirm a tracking number.
- TLS uses `setInsecure()`; pin the Cloudflare root CA for production. The main app uses its signed-in owner middleware; the standalone backend example denies owner routes unless real authentication is supplied.
- PDF export uses the browser print dialog with a print-ready report; choose “Save as PDF”. CSV export remains server-side.
