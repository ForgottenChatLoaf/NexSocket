# NexSocket Connection Architecture & Recovery Guide (BLE-First)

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

---

## 2. BLE Disconnection & Automatic Reconnection

1. **Out of Bluetooth Range:**
   - When the phone walks out of range, Web Bluetooth fires `gattserverdisconnected`.
   - `BleController` immediately invalidates stale GATT service and characteristic references, disables all four outlet buttons, marks outlet readings as `UNKNOWN` (preserving the last known values as `stale` historical text), and transitions to **Reconnecting**.
2. **Exponential-Backoff Recovery:**
   - Because the disconnection was unexpected (not triggered by the user clicking **Disconnect**), NexSocket automatically attempts `device.gatt.connect()` without showing the browser picker again, using delays of **1s, 2s, 4s, 8s, 15s, 30s** (at most one attempt in flight at a time).
   - If the browser tab is hidden or suspended, retries pause automatically (`visibilitychange`) and resume when the user returns to the tab.
3. **Returning Within Range:**
   - On a successful `gatt.connect()`, NexSocket **rediscovers** the primary service (`...def0`), retrieves `...def1` and `...def2`, reattaches `characteristicvaluechanged`, restarts notifications (`startNotifications()`), and reads the live GPIO state before re-enabling the four outlet buttons.
4. **ESP32 Power Loss & Restart:**
   - If the ESP32 loses power, the BLE link drops and NexSocket enters **Reconnecting** (or **Offline** after all backoff attempts finish).
   - When the ESP32 regains power, it initializes both outputs to `LOW` (OFF) and restarts BLE advertising (`NexSocket_01`). If the browser is still retrying—or when the user taps **Reconnect**—it reconnects and reads `NXS-XXXX|0|0`.
5. **Manual Reconnect & Browser Tab Limitations:**
   - If all 6 automatic attempts fail, NexSocket displays **Offline** and enables the **Reconnect** button.
   - If the browser tab is **closed** or **suspended by the OS**, Web Bluetooth cannot maintain background connections or run timers. On reopen, NexSocket uses `navigator.bluetooth.getDevices()` (where supported) to reconnect automatically, or prompts the user to tap **Reconnect**.
6. **Intentional User Disconnection:**
   - Tapping **Disconnect** sets `_intentionalDisconnect = true`, cancels any retry timer, and transitions to **Disconnected** without automatic retries.

---

## 3. Defense-Ready FAQ

| Question | Answer |
| :--- | :--- |
| **What happens if I walk away with my phone?** | The BLE link drops, controls disable with `UNKNOWN` (plus stale last-known text), and NexSocket retries automatically using exponential backoff (1s–30s). |
| **What happens when I walk back within range?** | NexSocket reconnects, rediscovers the GATT service/characteristics, restarts notifications, reads the live ESP32 GPIO states, and re-enables the four buttons. |
| **Does reconnecting turn my outlets ON or OFF?** | No. Reconnecting only reads the actual hardware state; only explicit user commands change GPIO outputs. |
| **What if the ESP32 is unplugged and plugged back in?** | The ESP32 goes offline while unpowered, then advertises again on boot (`NexSocket_01`). NexSocket reconnects and reads the fresh startup state (`OFF`). |
| **Why might I need to tap Reconnect?** | Either all 6 automatic backoff retries timed out while the device was off/out of range, or the browser closed/suspended the tab and requires a user gesture. |
| **Does NexSocket work if the browser tab is closed?** | No. Web Bluetooth runs inside an active browser tab; background reconnection when the tab is closed is not supported by browsers. |
