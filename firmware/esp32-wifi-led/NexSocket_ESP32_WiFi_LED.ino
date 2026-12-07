/*
 * NexSocket Prototype - ESP32 30-Pin BLE Provisioning + Wi-Fi LED Controller
 *
 * Architecture:
 *   - BLE (GATT Service 12345678-1234-5678-1234-56789abcdef0):
 *       * Wi-Fi Config Char (...abcdef3, Write): {"ssid":"...","password":"..."}
 *       * Wi-Fi Status Char (...abcdef4, Read/Notify): {"state":"unconfigured|connecting|connected|failed","ip":"..."}
 *   - Wi-Fi (HTTP on port 80 + mDNS nexsocket.local):
 *       * Serves the mobile-only NexSocket web UI at GET /
 *       * GET  /api/status
 *       * POST /api/outlet/1/on, /api/outlet/1/off
 *       * POST /api/outlet/2/on, /api/outlet/2/off
 *       * POST /api/all/on, /api/all/off
 *
 * Hardware (LED Testing Phase):
 *   - Board: ESP32 30-pin development board (WROOM-32, 3.3V GPIO logic)
 *   - Outlet 1 -> LED 1 on GPIO 26 (pin D26 / G26)
 *   - Outlet 2 -> LED 2 on GPIO 27 (pin D27 / G27)
 *   - Each LED MUST have its own 220-330 ohm resistor in series to GND.
 */

#include <WiFi.h>
#include <WebServer.h>
#include <ESPmDNS.h>
#include <Preferences.h>
#include <BLEDevice.h>
#include <BLEServer.h>
#include <BLEUtils.h>
#include <BLE2902.h>

// ---------------------------------------------------------------------------
// Verified Digital Output GPIO Pins (30-pin ESP32 DevKit)
// ---------------------------------------------------------------------------
const int PIN_LED_1 = 26;
const int PIN_LED_2 = 27;

// ---------------------------------------------------------------------------
// Documented NexSocket BLE Provisioning UUIDs
// ---------------------------------------------------------------------------
#define BLE_DEVICE_NAME       "NexSocket_01"
#define SERVICE_UUID          "12345678-1234-5678-1234-56789abcdef0"
#define WIFI_CONFIG_CHAR_UUID "12345678-1234-5678-1234-56789abcdef3"
#define WIFI_STATUS_CHAR_UUID "12345678-1234-5678-1234-56789abcdef4"

Preferences prefs;
WebServer server(80);
bool httpServerStarted = false;

BLECharacteristic* pWifiStatusChar = nullptr;
bool bleClientConnected = false;

// Pending Wi-Fi connection request from BLE callback (processed in loop())
volatile bool pendingWifiConnect = false;
String pendingSsid = "";
String pendingPassword = "";

bool wifiConnecting = false;
unsigned long wifiConnectStartMs = 0;
const unsigned long WIFI_CONNECT_TIMEOUT_MS = 15000;

// ---------------------------------------------------------------------------
// Embedded Mobile-Only Web UI (served over Wi-Fi at GET /)
// ---------------------------------------------------------------------------
const char INDEX_HTML[] PROGMEM = R"rawliteral(
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>NexSocket – Smart Outlet Controller</title>
  <style>
    :root {
      --color-primary: #0B1F3A; --color-brand: #2563EB; --color-accent: #22D3EE;
      --color-background: #F3F6FA; --color-surface: #FFFFFF; --color-surface-secondary: #F8FAFC;
      --color-text: #172B45; --color-text-secondary: #64748B; --color-border: #DFE6EF;
      --color-success: #166534; --color-success-bg: #DCFCE7;
      --color-off: #475569; --color-off-bg: #E9EEF5;
      --color-error: #B42318; --color-error-bg: #FEE4E2;
    }
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0; padding: 0; overflow-x: hidden;
      background-color: var(--color-background); color: var(--color-text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
      -webkit-tap-highlight-color: transparent;
    }
    body { min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; padding: 20px 14px 32px; }
    .app { width: 100%; max-width: 400px; background-color: var(--color-surface); border: 1px solid var(--color-border); border-top: 3px solid var(--color-accent); border-radius: 12px; padding: 20px 16px; }
    .app-header { display: flex; align-items: center; gap: 12px; padding-bottom: 16px; margin-bottom: 18px; border-bottom: 1px solid var(--color-border); }
    .app-logo { width: 44px; height: 44px; flex-shrink: 0; display: block; }
    .app-title { margin: 0; font-size: 1.5rem; font-weight: 800; letter-spacing: -0.02em; line-height: 1.15; color: var(--color-primary); }
    .app-title-accent { color: var(--color-brand); }
    .app-subtitle { margin: 3px 0 0; font-size: 0.875rem; font-weight: 500; color: var(--color-text-secondary); }
    .connection-card { background-color: var(--color-surface-secondary); border: 1px solid var(--color-border); border-radius: 12px; padding: 14px; margin-bottom: 20px; }
    .connection-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin-bottom: 10px; }
    .section-label { font-size: 0.875rem; font-weight: 700; color: var(--color-primary); }
    .connection-badge { font-size: 0.75rem; font-weight: 700; padding: 4px 10px; border-radius: 999px; background-color: var(--color-success-bg); color: var(--color-success); }
    .connection-badge.is-error { background-color: var(--color-error-bg); color: var(--color-error); }
    .status-breakdown { display: grid; grid-template-columns: 1fr; gap: 5px; padding: 10px 12px; background-color: var(--color-surface); border: 1px solid var(--color-border); border-radius: 8px; font-size: 0.75rem; color: var(--color-text-secondary); }
    .status-row { display: flex; justify-content: space-between; gap: 8px; }
    .status-row strong { color: var(--color-text); }
    .section-heading { margin: 0 0 10px; font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-secondary); }
    .outlet-list { display: flex; flex-direction: column; gap: 12px; }
    .outlet-card { display: flex; flex-direction: column; gap: 12px; padding: 14px; border-radius: 12px; border: 1px solid var(--color-border); background-color: var(--color-surface); }
    .outlet-card.is-on { border-color: #86EFAC; }
    .outlet-card-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .outlet-name { font-size: 1rem; font-weight: 700; color: var(--color-primary); }
    .outlet-state-pill { font-size: 0.75rem; font-weight: 700; padding: 4px 10px; border-radius: 999px; background-color: var(--color-off-bg); color: var(--color-off); }
    .outlet-card.is-on .outlet-state-pill { background-color: var(--color-success-bg); color: var(--color-success); }
    .control-btn { width: 100%; min-height: 50px; padding: 12px 16px; font-family: inherit; font-size: 1rem; font-weight: 600; border-radius: 10px; border: 1px solid var(--color-border); cursor: pointer; user-select: none; }
    .control-btn:disabled { background-color: #F1F5F9; border-color: var(--color-border); color: var(--color-text-secondary); cursor: not-allowed; }
    .outlet-toggle-btn { background-color: var(--color-brand); border-color: var(--color-brand); color: #FFFFFF; }
    .outlet-card.is-on .outlet-toggle-btn { background-color: var(--color-surface-secondary); border-color: var(--color-border); color: var(--color-text); }
    .global-section { margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--color-border); }
    .global-group { display: flex; flex-direction: column; gap: 10px; }
    .global-on { background-color: #EFF6FF; border-color: #BFDBFE; color: #1D4ED8; }
    .global-off { background-color: var(--color-error-bg); border-color: #FECACA; color: var(--color-error); }
    .status-message { margin: 12px 0 0; min-height: 1.25rem; font-size: 0.8125rem; line-height: 1.4; text-align: center; color: var(--color-text-secondary); }
    .status-message.is-error { color: var(--color-error); }
  </style>
</head>
<body>
  <main class="app">
    <header class="app-header">
      <svg class="app-logo" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" aria-label="NexSocket logo">
        <rect x="32" y="32" width="448" height="448" rx="112" fill="#0B1F3A"/>
        <path d="M342.2 206.4 A116 116 0 1 1 169.8 206.4" fill="none" stroke="#22D3EE" stroke-width="34" stroke-linecap="round"/>
        <path d="M280 100 L224 192 H252 L236 266 L294 164 H264 Z" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="8" stroke-linejoin="round"/>
        <rect x="216" y="298" width="20" height="58" rx="10" fill="#FFFFFF"/>
        <rect x="276" y="298" width="20" height="58" rx="10" fill="#FFFFFF"/>
      </svg>
      <div>
        <h1 class="app-title">Nex<span class="app-title-accent">Socket</span></h1>
        <p class="app-subtitle">Smart Outlet Controller</p>
      </div>
    </header>
    <section class="connection-card" aria-label="Device Connection">
      <div class="connection-header">
        <span class="section-label">Device Connection</span>
        <span id="connection-state" class="connection-badge">Device Online</span>
      </div>
      <div class="status-breakdown">
        <div class="status-row"><span>Bluetooth</span><strong>Optional (Wi-Fi active)</strong></div>
        <div class="status-row"><span>Wi-Fi</span><strong id="wifi-status-text">Connected</strong></div>
        <div class="status-row"><span>Device</span><strong id="device-status-text">Online</strong></div>
      </div>
    </section>
    <section aria-label="Individual Outlet Controls">
      <h2 class="section-heading">Outlet Controls</h2>
      <div class="outlet-list">
        <div id="outlet-1-card" class="outlet-card">
          <div class="outlet-card-header"><span class="outlet-name">Outlet 1</span><span id="outlet-1-badge" class="outlet-state-pill">OFF</span></div>
          <button type="button" id="btn-outlet-1" class="control-btn outlet-toggle-btn" aria-pressed="false">Turn On</button>
        </div>
        <div id="outlet-2-card" class="outlet-card">
          <div class="outlet-card-header"><span class="outlet-name">Outlet 2</span><span id="outlet-2-badge" class="outlet-state-pill">OFF</span></div>
          <button type="button" id="btn-outlet-2" class="control-btn outlet-toggle-btn" aria-pressed="false">Turn On</button>
        </div>
      </div>
    </section>
    <section class="global-section" aria-label="Global Controls">
      <h2 class="section-heading">Global Controls</h2>
      <div class="global-group">
        <button type="button" id="btn-all-on" class="control-btn global-on">Turn All On</button>
        <button type="button" id="btn-all-off" class="control-btn global-off">Turn All Off</button>
      </div>
    </section>
    <p id="status-message" class="status-message" role="status" aria-live="polite"></p>
  </main>
  <script>
    (function () {
      var c1 = document.getElementById('outlet-1-card'), b1 = document.getElementById('outlet-1-badge'), btn1 = document.getElementById('btn-outlet-1');
      var c2 = document.getElementById('outlet-2-card'), b2 = document.getElementById('outlet-2-badge'), btn2 = document.getElementById('btn-outlet-2');
      var btnAllOn = document.getElementById('btn-all-on'), btnAllOff = document.getElementById('btn-all-off');
      var connState = document.getElementById('connection-state'), devText = document.getElementById('device-status-text'), statusEl = document.getElementById('status-message');
      var buttons = [btn1, btn2, btnAllOn, btnAllOff], state = { outlet1: false, outlet2: false }, busy = false;
      function setMsg(t, err) { statusEl.textContent = t; statusEl.classList.toggle('is-error', Boolean(err)); }
      function setDisabled(d) { for (var i = 0; i < buttons.length; i++) buttons[i].disabled = d; }
      function renderCard(c, b, btn, on, pending) {
        c.classList.toggle('is-on', on); b.textContent = on ? 'ON' : 'OFF';
        btn.setAttribute('aria-pressed', on ? 'true' : 'false'); btn.textContent = pending || (on ? 'Turn Off' : 'Turn On');
      }
      function applyState(next) {
        state.outlet1 = next.outlet1; state.outlet2 = next.outlet2;
        renderCard(c1, b1, btn1, state.outlet1); renderCard(c2, b2, btn2, state.outlet2);
      }
      async function run(method, path, activeBtn) {
        if (busy) return;
        busy = true; setDisabled(true);
        if (activeBtn === btn1) renderCard(c1, b1, btn1, state.outlet1, 'Updating...');
        if (activeBtn === btn2) renderCard(c2, b2, btn2, state.outlet2, 'Updating...');
        try {
          var res = await fetch(path, { method: method, headers: { Accept: 'application/json' } });
          if (!res.ok) throw new Error('HTTP ' + res.status);
          applyState(await res.json());
          connState.textContent = 'Device Online'; connState.classList.remove('is-error'); devText.textContent = 'Online'; setMsg('', false);
        } catch (e) {
          applyState(state); connState.textContent = 'Connection Error'; connState.classList.add('is-error'); devText.textContent = 'Offline';
          setMsg('Command failed: ' + (e && e.message ? e.message : 'Network error'), true);
        } finally { busy = false; setDisabled(false); }
      }
      btn1.addEventListener('click', function () { run('POST', state.outlet1 ? '/api/outlet/1/off' : '/api/outlet/1/on', btn1); });
      btn2.addEventListener('click', function () { run('POST', state.outlet2 ? '/api/outlet/2/off' : '/api/outlet/2/on', btn2); });
      btnAllOn.addEventListener('click', function () { run('POST', '/api/all/on', btnAllOn); });
      btnAllOff.addEventListener('click', function () { run('POST', '/api/all/off', btnAllOff); });
      run('GET', '/api/status');
    })();
  </script>
</body>
</html>
)rawliteral";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
String extractJsonField(const String& json, const String& key) {
  String pattern = "\"" + key + "\":\"";
  int start = json.indexOf(pattern);
  if (start < 0) return "";
  start += pattern.length();
  int end = json.indexOf("\"", start);
  if (end < 0) return "";
  return json.substring(start, end);
}

void updateBleWifiStatus(const String& jsonPayload) {
  if (!pWifiStatusChar) return;
  pWifiStatusChar->setValue(jsonPayload.c_str());
  if (bleClientConnected) {
    pWifiStatusChar->notify();
  }
}

void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
}

void sendStatusJson() {
  bool outlet1On = (digitalRead(PIN_LED_1) == HIGH);
  bool outlet2On = (digitalRead(PIN_LED_2) == HIGH);
  String json = "{\"outlet1\":" + String(outlet1On ? "true" : "false") +
                ",\"outlet2\":" + String(outlet2On ? "true" : "false") + "}";
  sendCorsHeaders();
  server.send(200, "application/json", json);
}

void handleOptions() {
  sendCorsHeaders();
  server.send(204);
}

void startHttpServer() {
  if (httpServerStarted) return;

  if (MDNS.begin("nexsocket")) {
    Serial.println("[mDNS] http://nexsocket.local");
  }

  server.on("/", HTTP_GET, []() { server.send_P(200, "text/html", INDEX_HTML); });
  server.on("/api/status", HTTP_GET, sendStatusJson);
  server.on("/api/status", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/1/on", HTTP_POST, []() { digitalWrite(PIN_LED_1, HIGH); sendStatusJson(); });
  server.on("/api/outlet/1/on", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/1/off", HTTP_POST, []() { digitalWrite(PIN_LED_1, LOW); sendStatusJson(); });
  server.on("/api/outlet/1/off", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/2/on", HTTP_POST, []() { digitalWrite(PIN_LED_2, HIGH); sendStatusJson(); });
  server.on("/api/outlet/2/on", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/2/off", HTTP_POST, []() { digitalWrite(PIN_LED_2, LOW); sendStatusJson(); });
  server.on("/api/outlet/2/off", HTTP_OPTIONS, handleOptions);

  server.on("/api/all/on", HTTP_POST, []() { digitalWrite(PIN_LED_1, HIGH); digitalWrite(PIN_LED_2, HIGH); sendStatusJson(); });
  server.on("/api/all/on", HTTP_OPTIONS, handleOptions);

  server.on("/api/all/off", HTTP_POST, []() { digitalWrite(PIN_LED_1, LOW); digitalWrite(PIN_LED_2, LOW); sendStatusJson(); });
  server.on("/api/all/off", HTTP_OPTIONS, handleOptions);

  server.begin();
  httpServerStarted = true;
  Serial.println("[HTTP] Server started on port 80.");
}

void beginWifiConnect(const String& ssid, const String& password) {
  WiFi.mode(WIFI_STA);
  WiFi.disconnect();
  WiFi.begin(ssid.c_str(), password.c_str());
  wifiConnecting = true;
  wifiConnectStartMs = millis();
  updateBleWifiStatus("{\"state\":\"connecting\"}");
  Serial.printf("[WiFi] Connecting to %s...\n", ssid.c_str());
}

// ---------------------------------------------------------------------------
// BLE Callbacks
// ---------------------------------------------------------------------------
class ServerCallbacks : public BLEServerCallbacks {
  void onConnect(BLEServer* pServer) override {
    bleClientConnected = true;
    Serial.println("[BLE] Client connected");
  }
  void onDisconnect(BLEServer* pServer) override {
    bleClientConnected = false;
    Serial.println("[BLE] Client disconnected; restarting advertising");
    pServer->getAdvertising()->start();
  }
};

class WifiConfigCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    String raw = String(pCharacteristic->getValue().c_str());
    String ssid = extractJsonField(raw, "ssid");
    String pass = extractJsonField(raw, "password");
    if (ssid.length() == 0) {
      updateBleWifiStatus("{\"state\":\"failed\",\"error\":\"Missing SSID\"}");
      return;
    }
    pendingSsid = ssid;
    pendingPassword = pass;
    pendingWifiConnect = true;
  }
};

void setup() {
  Serial.begin(115200);

  // Initialize both LED outputs to OFF at startup.
  pinMode(PIN_LED_1, OUTPUT);
  pinMode(PIN_LED_2, OUTPUT);
  digitalWrite(PIN_LED_1, LOW);
  digitalWrite(PIN_LED_2, LOW);

  // Initialize BLE GATT provisioning server.
  BLEDevice::init(BLE_DEVICE_NAME);
  BLEServer* pServer = BLEDevice::createServer();
  pServer->setCallbacks(new ServerCallbacks());

  BLEService* pService = pServer->createService(SERVICE_UUID);
  BLECharacteristic* pConfigChar = pService->createCharacteristic(
    WIFI_CONFIG_CHAR_UUID,
    BLECharacteristic::PROPERTY_WRITE
  );
  pConfigChar->setCallbacks(new WifiConfigCallbacks());

  pWifiStatusChar = pService->createCharacteristic(
    WIFI_STATUS_CHAR_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pWifiStatusChar->addDescriptor(new BLE2902());
  updateBleWifiStatus("{\"state\":\"unconfigured\"}");

  pService->start();
  BLEAdvertising* pAdvertising = BLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(SERVICE_UUID);
  pAdvertising->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.println("[BLE] Advertising as " BLE_DEVICE_NAME);

  // Attempt Wi-Fi connection if credentials were previously saved.
  prefs.begin("nexsocket", true);
  String savedSsid = prefs.getString("ssid", "");
  String savedPass = prefs.getString("pass", "");
  prefs.end();

  if (savedSsid.length() > 0) {
    beginWifiConnect(savedSsid, savedPass);
  }
}

void loop() {
  if (pendingWifiConnect) {
    pendingWifiConnect = false;
    prefs.begin("nexsocket", false);
    prefs.putString("ssid", pendingSsid);
    prefs.putString("pass", pendingPassword);
    prefs.end();
    beginWifiConnect(pendingSsid, pendingPassword);
  }

  if (wifiConnecting) {
    if (WiFi.status() == WL_CONNECTED) {
      wifiConnecting = false;
      String ip = WiFi.localIP().toString();
      Serial.printf("[WiFi] Connected! IP: %s\n", ip.c_str());
      updateBleWifiStatus("{\"state\":\"connected\",\"ip\":\"" + ip + "\"}");
      startHttpServer();
    } else if (millis() - wifiConnectStartMs > WIFI_CONNECT_TIMEOUT_MS) {
      wifiConnecting = false;
      Serial.println("[WiFi] Connection timed out.");
      updateBleWifiStatus("{\"state\":\"failed\",\"error\":\"Wi-Fi connection timed out\"}");
    }
  }

  if (httpServerStarted) {
    server.handleClient();
  }
}
