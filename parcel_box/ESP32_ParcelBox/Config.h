#pragma once
#define STA_SSID    "RicoBlanco"
#define STA_PASS    "R!c0meowmeow"
#define AP_SSID     "ParcelBox-AP"
#define AP_PASS     "parcel2026"                 // print this on the box for riders (min 8 chars)
#define SERVER_BASE "https://pareceive.tech"
#define DEVICE_KEY  "CHANGE_ME_DEVICE_KEY"       // must equal DEVICE_KEY env var on the backend
#define TZ_OFFSET_S (8 * 3600)                   // Philippines UTC+8
#define DEBUG_LOG   1                            // 1 = print link/lock debug to Serial (115200)
#if DEBUG_LOG
#define DBG(...) Serial.printf(__VA_ARGS__)
#else
#define DBG(...)
#endif
#define DEFAULT_OWNER_UID "A3F77F22"            // used until the dashboard syncs a card; copy your UID from the "[rfid] scanned" log line
#define PASS_SALT   "pareceive|123456"                 // owner passcode hash = sha256(PASS_SALT + passcode)
