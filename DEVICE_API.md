# Parcel box device API

The browser talks only to this Express server. The ESP32 connects to the server over HTTPS using the `X-API-Key` header; the Uno communicates with the ESP32 locally over UART.

Configure `HARDWARE_API_KEY` on the server and provision the same secret to the ESP32. Set `DEVICE_ID` to a stable identifier (default `parcel-box-1`). Do not put the key in browser code or expose the server over plain HTTP.

## Live telemetry

`POST /api/hardware/telemetry`

Send a snapshot periodically while connected (for example, every 10 seconds). The server records only the latest snapshot per device; it does not add a history row for each heartbeat.

```json
{
  "device_id": "parcel-box-1",
  "weight_grams": 842.5,
  "door_status": "CLOSED",
  "ir_parcel_present": true,
  "timestamp": "2026-12-01T08:00:00.000Z",
  "uptime_ms": 123456,
  "firmware_version": "1.0.0"
}
```

`device_id`, `weight_grams`, `door_status`, and `ir_parcel_present` are required. `timestamp` may be ISO-8601 or Unix seconds/milliseconds; if omitted, the server timestamp is used. `uptime_ms` and `firmware_version` are optional. A successful request returns HTTP `202`; `received_at` is the server time used to determine online status.

The dashboard considers the device online while a telemetry request was received within `DEVICE_STALE_AFTER_MS` (default 30 seconds).

## Events

`POST /api/hardware/log`

Use the existing event payload (`event_type`, `door_status`, `ir_parcel_present`, optional weight, auth fields, and timestamps). Include a stable `event_id` and `device_id` for every event. Retry an offline event with the exact same IDs until the server acknowledges it: the first accepted event returns HTTP `201`; a replay returns HTTP `200` with `duplicate: true` and does not create another log or consume a rider code twice.

Supported `event_type` values are `DEPOSIT`, `RETRIEVAL`, `DOOR_EVENT`, and `INTRUSION_ALERT`.

## Commands

`GET /api/hardware/commands`

Poll for commands and current `authorized_rfid_uids`. A returned command contains its numeric `id`; the server marks it delivered when included in this response. For each command, report the outcome after handling it:

`POST /api/hardware/commands/{id}/result`

```json
{
  "outcome": "EXECUTED",
  "detail": "Door opened"
}
```

`outcome` must be `EXECUTED` or `FAILED`; `detail` is optional and limited to 200 characters. Repeating the same result is safe. A conflicting result, expired command, or command not yet delivered is rejected.

## Dashboard and offline behavior

Owner dashboard APIs require a signed-in owner session. The dashboard reads current telemetry separately from event history and reports stale devices as offline. Persist events in the ESP32 LittleFS queue and retry them with their original IDs after reconnecting; do not queue every heartbeat. Remote commands expire after two minutes.
