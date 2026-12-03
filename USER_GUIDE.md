# Confidential Box User Guide

This guide explains how the parcel box is used by its owner and by a delivery
rider. Keep the owner account and the box's Wi-Fi access details private.

## Quick overview

- **Riders** use a short-lived, one-time code from the box's local Wi-Fi portal
  to open the box and leave a parcel.
- **The owner** uses the registered RFID card, or the owner-only web dashboard,
  to manage and monitor the box.
- The dashboard is for the registered owner. Public information pages do not
  provide box controls.
- The box has three modes: **Auto** for normal use, **Maintenance** for sensor
  checks and load-cell tare, and **Sleep** to put the keypad/display to sleep.

## Before using the box

1. Make sure the box is powered and its door is fully closed.
2. The normal operating mode is **Auto**. Rider codes are rejected in
   Maintenance and Sleep modes.
3. Give the rider the box Wi-Fi name and password only when a delivery is
   expected. These details should come from the owner or the box label; they
   are deliberately not printed in this guide.
4. The rider's phone may say that this Wi-Fi network has no internet. That is
   expected: the local connection is used to open the code page.

## Rider: deposit a parcel

### 1. Connect to the box

1. At the box, note the Wi-Fi network name shown on its display or provided by
   the owner.
2. Connect your phone to that network using the password provided by the
   owner.
3. Stay connected even if the phone warns that there is no internet.
4. Open the sign-in page that appears automatically. If it does not appear,
   open `http://192.168.4.1` in your phone's browser.

The code page is available only through the box's local Wi-Fi connection. If
you cannot connect or open the page, contact the owner rather than trying to
force the door.

### 2. Get one active code

1. The page shows a batch of six-digit codes. If no codes are shown, wait a
   moment for the page to load.
2. Choose **one** code marked **ACTIVE**.
3. Use it promptly. Each code works once and expires after about two minutes.
4. If all codes have expired or been used, request a new batch and choose one
   active code. The system limits how often a new batch can be requested, so
   do not repeatedly press the button.

Treat the code like a key. Do not send it to other people or reuse it after it
has been accepted.

### 3. Enter the code and place the parcel

1. Confirm the box is in **Auto** mode. If it is not, ask the owner to switch
   it to Auto.
2. Enter all six digits on the box keypad. The code is submitted automatically
   when the sixth digit is entered.
3. Wait for the box to verify the code and unlock. Follow the display and
   buzzer; do not pull the door before it unlocks.
4. Place the parcel inside carefully, then close the door fully.
5. Allow a few seconds for the box to check the sensors and record the
   delivery.

The owner can review the delivery in the dashboard. The box records the door
activity, the code-based authentication, and available sensor readings after
the door closes.

### If the code is rejected

- **Invalid, expired, or already used:** return to the portal and use a
  different active code or request a fresh batch.
- **System busy:** wait for the current door operation to finish and try again.
- **Door open:** close it fully before trying another code.
- **Too many attempts:** after repeated failed attempts, keypad/RFID access is
  temporarily locked for about 30 seconds. Wait, then use a fresh code.
- If the box does not unlock after a valid code, do not force it. Contact the
  owner.

## Owner: sign in and open the dashboard

1. Open the parcel-box website and choose **Log in**.
2. Sign in with the owner's email address and password.
3. The dashboard shows the connection status, door state, parcel sensor,
   load-cell reading, rider-code status, box mode, and recent events.
4. Select **Log out** when finished, especially on a shared device.

Only the registered owner account can use the dashboard controls. The initial
owner setup uses a one-time setup token and the owner's RFID UID. Do not share
that token. After the owner setup has been completed, new public owner
registration is closed; an existing owner should sign in instead.

### Understand the live status

- **Online:** the box has checked in recently and is syncing.
- **Offline / Connection lost:** the server has not heard from the box recently.
  Check box power, Wi-Fi, and the server connection.
- **Waiting:** the dashboard has not received a first check-in yet.
- **Door:** shows whether the door is locked or open.
- **IR sensor:** shows whether the sensor detects a parcel.
- **HX711 load cell:** shows the latest valid weight. A dash means no valid
  reading is available; `0 g` can be a real empty reading or the result of a
  tare reference.
- **Rider OTP:** shows the latest active, used, or expired code status. Do not
  share active codes unless you intend to authorize a delivery.

The dashboard refreshes periodically. If it appears stale, check the last
contact time and refresh the page.

## Owner: choose a box mode

Use the **Box mode** controls in the dashboard. The page asks for confirmation
before changing modes.

### Auto — normal operation

- Use Auto for regular parcel deliveries and owner RFID access.
- The box accepts active rider codes in this mode.
- After about three minutes without activity, the keypad/display may enter
  low-power sleep automatically. A keypad wake key can wake it for use.

### Maintenance — sensor check and tare

1. Make sure the weighing platform is completely empty. Remove parcels and
   anything else resting on it.
2. In the dashboard, choose **Maintenance** and confirm the sensor check.
3. Wait for the result message. It reports the sensor check and whether the
   load-cell tare succeeded.
4. After the tare completes, place a known weight or parcel on the platform to
   check the reading.
5. Return the box to **Auto** when finished.

Taring while a parcel is on the platform makes that parcel part of the
zero-weight reference, so the display may then remain near `0 g`. Maintenance
is controlled from the owner's dashboard; there is no separate maintenance
code to enter on the keypad. Do not leave the box in Maintenance for normal
deliveries.

### Sleep / Wake

- Choose **Sleep / Wake** to put the keypad/display to sleep.
- In Sleep mode, rider codes are not accepted. Use **Auto** in the dashboard to
  resume normal operation.
- Pressing a keypad wake key while in Sleep mode also returns the box to Auto;
  the dashboard updates after the box syncs with the server.
- If the box is not responding to the dashboard, check that it is online first.

## Owner: access, RFID, and remote unlock

### Use the registered RFID card

In normal operation, tap the registered owner card on the RFID reader and wait
for the access confirmation before opening the door. After handling the box
contents, close the door fully. An owner RFID access is recorded as a
retrieval event.

If a card is not recognized, the door stays locked and the event is recorded as
an unrecognized RFID attempt. Check that the card's UID is the one registered
to the owner account. If replacing a card, obtain its UID from the installer or
another trusted source and enter it in the dashboard; the dashboard does not
scan a new card automatically. The box receives the update on its next server
poll.

### Queue a remote unlock

1. Sign in to the owner dashboard and confirm that the box is online.
2. Choose **Unlock box** and confirm the prompt only when you intend to open
   the box.
3. Watch the dashboard for the command status. The box must receive the command
   within two minutes; an unreceived command expires.
4. Wait for the box to report the result before assuming that it opened.

Remote unlock is not available in Maintenance mode. Use it carefully: anyone
physically at the box may be able to open the door once the command is carried
out.

## Owner: review delivery history

The event table lists recent activity, including deposits, retrievals, door
events, and intrusion alerts. Use the search box, event selector, and date
filters to narrow the list. **Export CSV** downloads the filtered records for
use in a spreadsheet.

Common event labels include:

- **Deposit:** a rider code was accepted and the box completed a delivery
  access cycle.
- **Retrieval:** owner access was used.
- **Successfully unlocked:** the registered RFID card unlocked the box.
- **RFID Unrecognized:** a card was presented but was not registered.
- **Door event:** may be a remote unlock or an unsuccessful door operation.
- **Unlock timed out — door never opened:** the lock relay was activated, but
  the door sensor did not detect the door opening before the safety timeout.
- **Intrusion alert:** the door was opened without recognized authorization.
  Check the box and contact the owner if the event was unexpected.

If the internet connection is temporarily unavailable, some events may appear
in the dashboard only after the box reconnects and uploads its queued records.

## Troubleshooting

| What you see | What to do |
| --- | --- |
| Rider Wi-Fi is not visible | Check that the box is powered and ask the owner to confirm the displayed network name and that the box is operating. |
| Captive page does not open | Stay connected to the box Wi-Fi and open `http://192.168.4.1`. |
| Rider codes are expired or used | Request a fresh batch and enter one active six-digit code. |
| Code is rejected in Sleep or Maintenance | Ask the owner to switch the box to Auto. |
| Dashboard says Offline | Check box power and Wi-Fi, then check the server connection. Local box behavior and dashboard connectivity are separate. |
| Weight is `0 g` after Maintenance | Confirm the platform was empty during tare, then place the test parcel or known weight after tare completes. |
| Weight shows a dash or unavailable | The box has not received a valid load-cell sample. Check that the box is awake and connected; if it persists, ask the installer to check the HX711 wiring and calibration. |
| Door was opened without authorization | Close it fully, do not force the lock, and review the dashboard event. |

## Security and safe use

- Share the box Wi-Fi password only with the expected rider. Anyone who can
  join the box's rider network may be able to view or request rider codes.
- Never share the owner password, one-time setup token, or active rider codes
  publicly.
- Do not force the door, tamper with the lock, or leave the box open.
- If the box reports an unexpected door event or intrusion alert, secure the
  door and notify the owner.
