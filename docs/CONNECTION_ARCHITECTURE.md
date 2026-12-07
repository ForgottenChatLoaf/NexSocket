# NexSocket Connection Architecture (BLE-First)

**NexSocket** uses **Bluetooth Low Energy (BLE)** as its primary control transport (`Phone browser → BLE → ESP32 → GPIO outputs`), requiring **no Wi-Fi router or internet connection** during operation. Wi-Fi provisioning and local HTTP remain **optional** add-ons.

---

## 1. Documented BLE GATT Protocol

- **Advertised Name:** `NexSocket_01`
- **Primary Service UUID:** `12345678-1234-5678-1234-56789abcdef0`

| Characteristic | UUID | Properties | Format |
| :--- | :--- | :--- | :--- |
| **Outlet Command** (Primary) | `12345678-1234-5678-1234-56789abcdef1` | `Write` | UTF-8 command string: `OUTLET1_ON`, `OUTLET1_OFF`, `OUTLET2_ON`, `OUTLET2_OFF`, `ALL_ON`, `ALL_OFF` |
| **Outlet State** (Primary) | `12345678-1234-5678-1234-56789abcdef2` | `Read`, `Notify` | Compact UTF-8 `NXS-XXXX\|0\|0` (12 bytes, fits single-packet 20-byte BLE MTU; JSON also supported by client) |
| **Wi-Fi Config** (Optional) | `12345678-1234-5678-1234-56789abcdef3` | `Write` | UTF-8 JSON: `{"ssid":"...","password":"..."}` |
| **Wi-Fi Status** (Optional) | `12345678-1234-5678-1234-56789abcdef4` | `Read`, `Notify` | UTF-8 JSON: `{"state":"unconfigured\|connecting\|connected\|failed","deviceId":"...","ip":"..."}` |

### Protocol Guarantees
- ESP32 reads actual GPIO output levels (`digitalRead(PIN_LED_1)`, `digitalRead(PIN_LED_2)`) before publishing `Outlet State`.
- Malformed commands written to `...def1` are ignored without changing any GPIO state.
- Reconnecting BLE does **not** alter GPIO outputs; the browser reads `...def2` to synchronize `Outlet 1` and `Outlet 2`.
- BLE MTU is set to `185` bytes in firmware so JSON payloads are never truncated at 20 bytes.

---

## 2. Optional Wi-Fi & Browser Support

- **Web Bluetooth support:** Chrome (Android & Desktop) and Edge (Desktop) over `HTTPS` or `http://localhost`.
- **Wi-Fi Optional:** Wi-Fi is never required to enable the four outlet controls. If configured optionally, the ESP32 also exposes its local HTTP API (`/api/status`, `/api/outlet/1/on`, etc.) and mDNS (`nexsocket-xxxx.local`).
- **Browser Storage:** `localStorage` remembers non-sensitive metadata (`deviceId`, `deviceName`, `lastIp`, `hostname`) and never stores Wi-Fi passwords.
