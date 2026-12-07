# NexSocket Connection & Local-Network Communication Architecture

This document defines how the **NexSocket** web application discovers, provisions, and communicates with the **ESP32 (30-pin WROOM-32)** over BLE and local Wi-Fi, including browser security constraints.

---

## 1. Two-Phase Wireless Architecture (Confirmed)

- **Target Platforms:** Android phones (Chrome) and desktop browsers (Chrome / Edge).
- **Initial Setup / Provisioning (BLE):** Web Bluetooth on `HTTPS` or `http://localhost` discovers the ESP32, sends Wi-Fi credentials, and receives the ESP32's confirmed local IPv4 address.
- **Normal Operation (Wi-Fi / HTTP):** After provisioning, the user opens `http://<ESP32_IP>/` (served directly by the ESP32 over local Wi-Fi) or connects from `http://localhost/?esp=http://<ESP32_IP>`. All four outlet buttons communicate over local Wi-Fi HTTP and reflect actual GPIO/LED states (`digitalRead`).

### Documented BLE Provisioning GATT Protocol

Extends the documented NexSocket GATT Service (`docs/BLUETOOTH_PROTOCOL.md`):

- **Advertised Name:** `NexSocket_01`
- **Service UUID:** `12345678-1234-5678-1234-56789abcdef0`
- **Wi-Fi Config Characteristic (Write):** `12345678-1234-5678-1234-56789abcdef3`
  - Payload: UTF-8 JSON `{"ssid":"<network>","password":"<password>"}`
- **Wi-Fi Status Characteristic (Read / Notify):** `12345678-1234-5678-1234-56789abcdef4`
  - Payloads (UTF-8 JSON):
    - `{"state":"unconfigured"}`
    - `{"state":"connecting"}`
    - `{"state":"connected","ip":"192.168.x.x"}`
    - `{"state":"failed","error":"<reason>"}`

- **Coexistence:** On the original ESP32 (WROOM-32), BLE and Wi-Fi share the 2.4 GHz radio. Firmware uses Arduino ESP32 Wi-Fi + BLE coexistence and persists Wi-Fi credentials in NVS (`Preferences`).

---

## 2. Device Discovery & Local Addressing

Once the ESP32 connects to the user's Wi-Fi network, the web app needs the ESP32's address on the LAN:

1. **BLE Provisioning Handoff (Recommended primary):**
   - After the ESP32 connects to Wi-Fi, it confirms Wi-Fi connectivity and reports its assigned **local IPv4 address** (e.g., `192.168.1.42`) back to the web app over the provisioning channel.
2. **mDNS Hostname (`http://nexsocket.local`):**
   - ESP32 advertises `nexsocket.local` via `ESPmDNS`.
   - Supported natively on macOS, iOS, and modern Windows 10/11, but **inconsistent on Android** (many Android devices/browsers do not resolve `.local` mDNS hostnames reliably).
   - Therefore, returning the **IPv4 address** during provisioning is much more reliable than relying on `.local` alone.

---

## 3. Browser Security Restrictions (Critical)

| Constraint | Impact on NexSocket | Mitigation / Design Choice |
| :--- | :--- | :--- |
| **Web Bluetooth requires HTTPS (or `localhost`)** | `navigator.bluetooth` is undefined on plain `http://192.168.x.x` pages. | BLE pairing can only run when the web app is loaded from `https://...` or `http://localhost`. |
| **Mixed Content (`HTTPS` -> `HTTP` blocked)** | A web app loaded from `https://...` **cannot** send `fetch()` requests to `http://192.168.1.42` (browsers block insecure HTTP requests from HTTPS pages, including private LAN IPs in Chrome). | Choose one of:<br>1. **Redirect after BLE setup:** Use HTTPS/localhost for BLE provisioning, then redirect the user to `http://<ESP32_IP>/` (served directly by the ESP32 over HTTP).<br>2. **ESP32-only hosting + SoftAP setup:** ESP32 starts in SoftAP mode (`http://192.168.4.1`) for Wi-Fi setup (works on all phones including iPhone), then serves the app over `http://<ESP32_IP>/` on the home Wi-Fi.<br>3. **Local HTTPS on ESP32:** Requires a trusted certificate (difficult on raw LAN IPs). |
| **CORS** | Cross-origin `fetch()` from `localhost` to `<ESP32_IP>` requires CORS headers. | ESP32 firmware already includes `Access-Control-Allow-Origin: *` and `OPTIONS` preflight handlers. |
| **iOS Safari** | Does not support Web Bluetooth at all. | If iPhone support is required, **Wi-Fi SoftAP** provisioning must be available as a fallback (or primary setup). |

---

## 4. UI Pairing States

The **Device Connection** section sits above the four outlet controls and uses these states:
- `Not connected`
- `Searching for devices`
- `Device discovered`
- `Pairing...`
- `Connected`
- `Disconnected`
- `Connection failed`

The `Pair Device` button is strictly a connection control and does not replace or alter the four outlet control buttons.
