# Confidential Box — IoT Parcel-Receiving System

## Project overview

Confidential Box is an IoT parcel box designed to let a delivery rider deposit a parcel without the owner being present. A local Wi-Fi portal provides short-lived, single-use access codes. Sensors record door activity and parcel readings, while an owner dashboard displays device status and event history.

The project combines embedded control, local authentication, wireless communication, a web API, cloud data storage, and a browser-based dashboard.

## Main functions

- **Rider access:** The ESP32 hosts a password-protected Wi-Fi access point and a local captive portal. The portal issues six-digit, one-time codes that expire after about two minutes.
- **Owner access:** The owner can use a registered RFID card or a six-digit owner passcode. The dashboard also supports a queued remote unlock when the device is online.
- **Parcel monitoring:** A door sensor, IR sensor, and load cell report door activity, parcel presence, and weight when available.
- **Dashboard:** The owner can view recent events, device connectivity, box mode, and sensor readings; search or filter logs; and export filtered logs as CSV or a print-ready PDF.
- **Preferences:** An owner can configure the ESP32's station Wi-Fi credentials in the dashboard. The firmware saves received credentials using ESP32 `Preferences`.
- **Operating modes:** Auto is for normal use; Maintenance performs sensor checks and load-cell tare; Sleep reduces keypad/display activity.
- **Offline event queue:** The ESP32 stores events locally when the server is unreachable and uploads them after connectivity returns.

## System architecture

| Part | Responsibility |
| --- | --- |
| Arduino Uno | Keypad, display, and sensor interface; exchanges commands and readings with the ESP32 over UART. |
| ESP32 | RFID and access-code verification, lock control, local Wi-Fi portal, telemetry, offline event queue, and server communication. |
| Sensors and actuators | Door/reed switch, IR parcel sensor, HX711/load cell, RFID reader, and solenoid lock provide the physical inputs and outputs. |
| Web application | Node.js and Express serve the owner dashboard, authentication, and device APIs. |
| Data storage | SQLite stores owner accounts; Firebase Realtime Database stores device state, events, and configuration. |

The browser communicates with the Express application. The ESP32 communicates with the server over HTTPS using a device key. The Uno-to-ESP32 connection is local and does not require the Uno to connect to the internet.

## Typical delivery workflow

1. The rider connects to the box's local Wi-Fi and opens its portal.
2. The rider selects an active code and enters it on the box keypad.
3. The ESP32 validates the code and controls the lock. Codes are single-use and expire.
4. The rider places the parcel inside and closes the door.
5. The sensors capture available readings. The ESP32 records the event locally and syncs it to the server when connected.
6. The owner reviews the event and sensor information in the dashboard.

## Repository guide

- [`dashboard.html`](dashboard.html) — owner dashboard and log export UI.
- [`src/`](src/) — Express application, authentication, database helpers, and API routes.
- [`parcel_box/ESP32_ParcelBox/`](parcel_box/ESP32_ParcelBox/) — ESP32 firmware.
- [`parcel_box/Uno_ParcelBox/`](parcel_box/Uno_ParcelBox/) — Arduino Uno firmware.
- [`assets/hardware-master-pinout.png`](assets/hardware-master-pinout.png) and [`assets/hardware-slave-pinout.png`](assets/hardware-slave-pinout.png) — hardware pinout diagrams.
- [`USER_GUIDE.md`](USER_GUIDE.md) — owner and rider instructions.
- [`BOX_QUICK_GUIDE.md`](BOX_QUICK_GUIDE.md) — short rider instructions.
- [`parcel_box/README.md`](parcel_box/README.md) — firmware, backend, and deployment details.

## Running the web application

Requirements: Node.js 18 or later, the project dependencies, and valid private configuration for the deployment.

1. Install dependencies from the repository root:

   ```sh
   npm install
   ```

2. Configure the private environment and Firebase service credentials as described in [`parcel_box/README.md`](parcel_box/README.md). Do not commit `.env`, service-account files, device keys, Wi-Fi passwords, or owner setup tokens.
3. Start the server:

   ```sh
   npm start
   ```

4. Open the configured local application address in a browser. Owner dashboard access requires a configured owner account and a registered RFID UID.

The dashboard's live device features require the ESP32 to be configured and connected to the same deployment. Starting the web server alone does not demonstrate physical lock or sensor operation.

## Demonstration checklist

- Show the box's local portal and explain code expiry and single-use behavior.
- Demonstrate a valid deposit and observe the door and sensor event in the dashboard.
- Show how owner RFID or passcode access is distinguished from rider access.
- Use the dashboard to review and filter events, then create a PDF or CSV export.
- If hardware and a live backend are available, demonstrate Maintenance mode and confirm the load-cell tare with an empty platform.
- Explain the difference between local access at the box and cloud-dependent dashboard functions.

## Safety, security, and project limitations

- Keep all Wi-Fi credentials, owner credentials, device keys, Firebase service-account files, and setup tokens private.
- Share the rider-network password only with intended users. Anyone allowed onto the local rider network may be able to access the code portal.
- Remote unlock and dashboard updates depend on the device having server connectivity. Local access and queued event recording are designed to continue during temporary internet outages.
- Calibrate the load cell and verify the sensor polarity and lock wiring on the actual hardware. Tare only when the weighing platform is empty.
- Test the lock and power circuitry safely before leaving the device unattended. Never force the door or rely on an unverified sensor reading.
- Hardware behavior, Firebase configuration, and network availability must be verified on the actual deployment; the source repository alone cannot confirm them.

## Learning outcomes

This project demonstrates embedded state handling, sensor integration, device-to-device serial communication, local authentication, offline-first event handling, authenticated web APIs, cloud-backed monitoring, and a user-facing dashboard.
