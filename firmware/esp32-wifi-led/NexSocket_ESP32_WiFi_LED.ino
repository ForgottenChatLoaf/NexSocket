/*
 * NexSocket Prototype - ESP32 30-Pin BLE-First Smart Outlet Controller
 *
 * Primary Communication (BLE Direct Control):
 *   - Advertised Name: NexSocket_01
 *   - Service UUID:    12345678-1234-5678-1234-56789abcdef0
 *   - Outlet Command:  12345678-1234-5678-1234-56789abcdef1 (Write)
 *       Commands: OUTLET1_ON, OUTLET1_OFF, OUTLET2_ON, OUTLET2_OFF, ALL_ON, ALL_OFF
 *   - Outlet State:    12345678-1234-5678-1234-56789abcdef2 (Read, Notify)
 *       Payload:  NXS-XXXX|0|0 (<= 20 bytes so it fits single-packet BLE MTU)
 *
 * Optional Wi-Fi Provisioning & HTTP Server:
 *   - Wi-Fi Config:    12345678-1234-5678-1234-56789abcdef3 (Write)
 *   - Wi-Fi Status:    12345678-1234-5678-1234-56789abcdef4 (Read, Notify)
 *
 * Hardware (LED Testing Phase):
 *   - Board: ESP32 30-pin USB Type-C development board (WROOM-32, 3.3V GPIO logic)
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
// Verified Digital Output GPIO Pins & Polarity (30-pin ESP32 DevKit)
// ---------------------------------------------------------------------------
// Current prototype uses LEDs to GND (active-HIGH).
// Note: Many relay modules are active-LOW; verify hardware before changing polarity.
#define FIRMWARE_VERSION        "0.3.1"
#define OUTLET_ACTIVE_LEVEL     HIGH
#define OUTLET_INACTIVE_LEVEL   LOW

const int PIN_LED_1 = 26;
const int PIN_LED_2 = 27;

bool getLogicalOutlet(int pin) {
  return digitalRead(pin) == OUTLET_ACTIVE_LEVEL;
}

void setLogicalOutlet(int pin, bool turnOn) {
  digitalWrite(pin, turnOn ? OUTLET_ACTIVE_LEVEL : OUTLET_INACTIVE_LEVEL);
}

// ---------------------------------------------------------------------------
// Documented NexSocket BLE GATT UUIDs
// ---------------------------------------------------------------------------
#define DEFAULT_DEVICE_NAME     "NexSocket_01"
#define SERVICE_UUID            "12345678-1234-5678-1234-56789abcdef0"
#define OUTLET_COMMAND_CHAR_UUID "12345678-1234-5678-1234-56789abcdef1"
#define OUTLET_STATE_CHAR_UUID   "12345678-1234-5678-1234-56789abcdef2"
#define WIFI_CONFIG_CHAR_UUID    "12345678-1234-5678-1234-56789abcdef3"
#define WIFI_STATUS_CHAR_UUID    "12345678-1234-5678-1234-56789abcdef4"

enum OutletCommandType {
  CMD_NONE = 0,
  CMD_OUTLET1_ON,
  CMD_OUTLET1_OFF,
  CMD_OUTLET2_ON,
  CMD_OUTLET2_OFF,
  CMD_ALL_ON,
  CMD_ALL_OFF
};

Preferences prefs;
WebServer server(80);
bool httpServerStarted = false;
bool mdnsStarted = false;

String deviceId = "";
String deviceName = DEFAULT_DEVICE_NAME;
String mdnsHost = "";

BLECharacteristic* pOutletStateChar = nullptr;
BLECharacteristic* pWifiStatusChar = nullptr;
bool bleClientConnected = false;

// Pending commands queued from BLE callbacks (processed safely in loop())
volatile OutletCommandType pendingOutletCmd = CMD_NONE;
volatile bool pendingWifiConnect = false;
String pendingSsid = "";
String pendingPassword = "";

bool hasSavedWifi = false;
bool wifiConnecting = false;
bool wifiWasConnected = false;
unsigned long wifiConnectStartMs = 0;
const unsigned long WIFI_CONNECT_TIMEOUT_MS = 15000;

// ---------------------------------------------------------------------------
// Embedded Mobile-Only Web UI (optional local HTTP fallback)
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
    }
    body { min-height: 100vh; display: flex; justify-content: center; align-items: flex-start; padding: 20px 14px 32px; }
    .app { width: 100%; max-width: 400px; background-color: var(--color-surface); border: 1px solid var(--color-border); border-top: 3px solid var(--color-accent); border-radius: 12px; padding: 20px 16px; }
    .app-header { display: flex; align-items: center; gap: 12px; padding-bottom: 16px; margin-bottom: 18px; border-bottom: 1px solid var(--color-border); }
    .app-title { margin: 0; font-size: 1.5rem; font-weight: 800; letter-spacing: -0.02em; color: var(--color-primary); }
    .app-title-accent { color: var(--color-brand); }
    .app-subtitle { margin: 3px 0 0; font-size: 0.875rem; color: var(--color-text-secondary); }
    .section-heading { margin: 0 0 10px; font-size: 0.75rem; font-weight: 700; text-transform: uppercase; letter-spacing: 0.05em; color: var(--color-text-secondary); }
    .outlet-list { display: flex; flex-direction: column; gap: 12px; }
    .outlet-card { display: flex; flex-direction: column; gap: 12px; padding: 14px; border-radius: 12px; border: 1px solid var(--color-border); background-color: var(--color-surface); }
    .outlet-card.is-on { border-color: #86EFAC; }
    .outlet-card-header { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .outlet-name { font-size: 1rem; font-weight: 700; color: var(--color-primary); }
    .outlet-state-pill { font-size: 0.75rem; font-weight: 700; padding: 4px 10px; border-radius: 999px; background-color: var(--color-off-bg); color: var(--color-off); }
    .outlet-card.is-on .outlet-state-pill { background-color: var(--color-success-bg); color: var(--color-success); }
    .control-btn { width: 100%; min-height: 50px; padding: 12px 16px; font-family: inherit; font-size: 1rem; font-weight: 600; border-radius: 10px; border: 1px solid var(--color-border); cursor: pointer; }
    .control-btn:disabled { background-color: #F1F5F9; color: var(--color-text-secondary); cursor: not-allowed; }
    .outlet-toggle-btn { background-color: var(--color-brand); border-color: var(--color-brand); color: #FFFFFF; }
    .outlet-card.is-on .outlet-toggle-btn { background-color: var(--color-surface-secondary); border-color: var(--color-border); color: var(--color-text); }
    .global-section { margin-top: 20px; padding-top: 20px; border-top: 1px solid var(--color-border); }
    .global-group { display: flex; flex-direction: column; gap: 10px; }
    .global-on { background-color: #EFF6FF; border-color: #BFDBFE; color: #1D4ED8; }
    .global-off { background-color: var(--color-error-bg); border-color: #FECACA; color: var(--color-error); }
  </style>
</head>
<body>
  <main class="app">
    <header class="app-header">
      <div>
        <h1 class="app-title">Nex<span class="app-title-accent">Socket</span></h1>
        <p class="app-subtitle">Smart Outlet Controller (Local HTTP)</p>
      </div>
    </header>
    <section>
      <h2 class="section-heading">Outlet Controls</h2>
      <div class="outlet-list">
        <div id="outlet-1-card" class="outlet-card">
          <div class="outlet-card-header"><span class="outlet-name">Outlet 1</span><span id="outlet-1-badge" class="outlet-state-pill">UNKNOWN</span></div>
          <button type="button" id="btn-outlet-1" class="control-btn outlet-toggle-btn" disabled>Unavailable</button>
        </div>
        <div id="outlet-2-card" class="outlet-card">
          <div class="outlet-card-header"><span class="outlet-name">Outlet 2</span><span id="outlet-2-badge" class="outlet-state-pill">UNKNOWN</span></div>
          <button type="button" id="btn-outlet-2" class="control-btn outlet-toggle-btn" disabled>Unavailable</button>
        </div>
      </div>
    </section>
    <section class="global-section">
      <h2 class="section-heading">Global Controls</h2>
      <div class="global-group">
        <button type="button" id="btn-all-on" class="control-btn global-on" disabled>Turn All On</button>
        <button type="button" id="btn-all-off" class="control-btn global-off" disabled>Turn All Off</button>
      </div>
    </section>
  </main>
  <script>
    (function () {
      var c1 = document.getElementById('outlet-1-card'), b1 = document.getElementById('outlet-1-badge'), btn1 = document.getElementById('btn-outlet-1');
      var c2 = document.getElementById('outlet-2-card'), b2 = document.getElementById('outlet-2-badge'), btn2 = document.getElementById('btn-outlet-2');
      var btnAllOn = document.getElementById('btn-all-on'), btnAllOff = document.getElementById('btn-all-off');
      var buttons = [btn1, btn2, btnAllOn, btnAllOff], state = { outlet1: null, outlet2: null }, busy = false;
      function setDisabled(d) { for (var i = 0; i < buttons.length; i++) buttons[i].disabled = d; }
      function renderCard(c, b, btn, val) {
        c.classList.toggle('is-on', val === true);
        b.textContent = val === null ? 'UNKNOWN' : (val ? 'ON' : 'OFF');
        btn.textContent = val === null ? 'Unavailable' : (val ? 'Turn Off' : 'Turn On');
      }
      function applyState(next) {
        state.outlet1 = next.outlet1; state.outlet2 = next.outlet2;
        renderCard(c1, b1, btn1, state.outlet1); renderCard(c2, b2, btn2, state.outlet2);
      }
      async function run(method, path) {
        if (busy) return;
        busy = true; setDisabled(true);
        try {
          var res = await fetch(path, { method: method, headers: { Accept: 'application/json' } });
          if (res.ok) applyState(await res.json());
        } finally { busy = false; if (state.outlet1 !== null) setDisabled(false); }
      }
      btn1.addEventListener('click', function () { if (state.outlet1 !== null) run('POST', state.outlet1 ? '/api/outlet/1/off' : '/api/outlet/1/on'); });
      btn2.addEventListener('click', function () { if (state.outlet2 !== null) run('POST', state.outlet2 ? '/api/outlet/2/off' : '/api/outlet/2/on'); });
      btnAllOn.addEventListener('click', function () { run('POST', '/api/all/on'); });
      btnAllOff.addEventListener('click', function () { run('POST', '/api/all/off'); });
      run('GET', '/api/status');
    })();
  </script>
</body>
</html>
)rawliteral";

// ---------------------------------------------------------------------------
// Persistent Identity & State Publishing
// ---------------------------------------------------------------------------
void initDeviceIdentity() {
  prefs.begin("nexsocket", false);
  deviceId = prefs.getString("deviceId", "");
  deviceName = prefs.getString("deviceName", DEFAULT_DEVICE_NAME);
  mdnsHost = prefs.getString("mdnsHost", "");

  if (deviceId.length() == 0 || mdnsHost.length() == 0) {
    uint64_t chipMac = ESP.getEfuseMac();
    uint16_t suffix = (uint16_t)((chipMac >> 32) ^ (chipMac & 0xFFFF));
    char idBuf[16];
    snprintf(idBuf, sizeof(idBuf), "NXS-%04X", suffix);
    char hostBuf[24];
    snprintf(hostBuf, sizeof(hostBuf), "nexsocket-%04x", suffix);

    deviceId = String(idBuf);
    mdnsHost = String(hostBuf);
    deviceName = DEFAULT_DEVICE_NAME;

    prefs.putString("deviceId", deviceId);
    prefs.putString("deviceName", deviceName);
    prefs.putString("mdnsHost", mdnsHost);
  }
  prefs.end();

  Serial.printf("[Identity] ID=%s Name=%s Host=%s.local\n",
                deviceId.c_str(), deviceName.c_str(), mdnsHost.c_str());
}

String buildOutletStatePayload() {
  int outlet1Bit = getLogicalOutlet(PIN_LED_1) ? 1 : 0;
  int outlet2Bit = getLogicalOutlet(PIN_LED_2) ? 1 : 0;
  return deviceId + "|" + String(outlet1Bit) + "|" + String(outlet2Bit);
}

void publishOutletState() {
  if (!pOutletStateChar) return;
  String payload = buildOutletStatePayload();
  pOutletStateChar->setValue(payload.c_str());
  if (bleClientConnected) {
    pOutletStateChar->notify();
  }
  Serial.printf("[BLE] Outlet State: %s\n", payload.c_str());
}

String extractJsonField(const String& json, const String& key) {
  String pattern = "\"" + key + "\":\"";
  int start = json.indexOf(pattern);
  if (start < 0) return "";
  start += pattern.length();

  String result = "";
  bool escaped = false;
  for (int i = start; i < (int)json.length(); i++) {
    char c = json.charAt(i);
    if (escaped) {
      result += c;
      escaped = false;
    } else if (c == '\\') {
      escaped = true;
    } else if (c == '"') {
      return result;
    } else {
      result += c;
    }
  }
  return "";
}

String buildBleStatusJson(const String& state, const String& ip = "", const String& errMsg = "") {
  String json = "{\"state\":\"" + state + "\"";
  json += ",\"deviceId\":\"" + deviceId + "\"";
  json += ",\"deviceName\":\"" + deviceName + "\"";
  json += ",\"hostname\":\"" + mdnsHost + ".local\"";
  if (ip.length() > 0) {
    json += ",\"ip\":\"" + ip + "\"";
  }
  if (errMsg.length() > 0) {
    json += ",\"error\":\"" + errMsg + "\"";
  }
  json += "}";
  return json;
}

void updateBleWifiStatus(const String& jsonPayload) {
  if (!pWifiStatusChar) return;
  pWifiStatusChar->setValue(jsonPayload.c_str());
  if (bleClientConnected) {
    pWifiStatusChar->notify();
  }
}

// ---------------------------------------------------------------------------
// Optional HTTP Server & Trusted Origin CORS
// ---------------------------------------------------------------------------
bool isTrustedOrigin(const String& origin) {
  if (origin.length() == 0) return false;
  if (origin.startsWith("https://") && origin.endsWith(".vercel.app")) return true;
  if (origin.startsWith("http://localhost") || origin.startsWith("http://127.0.0.1")) return true;
  return false;
}

void sendCorsHeaders() {
  String origin = server.header("Origin");
  if (isTrustedOrigin(origin)) {
    server.sendHeader("Access-Control-Allow-Origin", origin);
    server.sendHeader("Vary", "Origin");
  }
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type, Accept");
}

void sendStatusJson() {
  bool outlet1On = getLogicalOutlet(PIN_LED_1);
  bool outlet2On = getLogicalOutlet(PIN_LED_2);
  String ip = WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString() : "";

  String json = "{";
  json += "\"deviceId\":\"" + deviceId + "\",";
  json += "\"deviceName\":\"" + deviceName + "\",";
  json += "\"firmwareVersion\":\"" FIRMWARE_VERSION "\",";
  json += "\"hostname\":\"" + mdnsHost + ".local\",";
  json += "\"ip\":\"" + ip + "\",";
  json += "\"wifiConnected\":" + String(WiFi.status() == WL_CONNECTED ? "true" : "false") + ",";
  json += "\"outlet1\":" + String(outlet1On ? "true" : "false") + ",";
  json += "\"outlet2\":" + String(outlet2On ? "true" : "false");
  json += "}";

  sendCorsHeaders();
  server.send(200, "application/json", json);
}

void handleOptions() {
  sendCorsHeaders();
  server.send(204);
}

void startHttpServer() {
  if (!mdnsStarted) {
    if (MDNS.begin(mdnsHost.c_str())) {
      mdnsStarted = true;
      MDNS.addService("http", "tcp", 80);
      Serial.printf("[mDNS] http://%s.local\n", mdnsHost.c_str());
    }
  }

  if (httpServerStarted) return;

  const char* headerKeys[] = { "Origin" };
  server.collectHeaders(headerKeys, 1);

  server.on("/", HTTP_GET, []() { server.send_P(200, "text/html", INDEX_HTML); });
  server.on("/api/status", HTTP_GET, sendStatusJson);
  server.on("/api/status", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/1/on", HTTP_POST, []() { digitalWrite(PIN_LED_1, HIGH); publishOutletState(); sendStatusJson(); });
  server.on("/api/outlet/1/on", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/1/off", HTTP_POST, []() { digitalWrite(PIN_LED_1, LOW); publishOutletState(); sendStatusJson(); });
  server.on("/api/outlet/1/off", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/2/on", HTTP_POST, []() { digitalWrite(PIN_LED_2, HIGH); publishOutletState(); sendStatusJson(); });
  server.on("/api/outlet/2/on", HTTP_OPTIONS, handleOptions);

  server.on("/api/outlet/2/off", HTTP_POST, []() { digitalWrite(PIN_LED_2, LOW); publishOutletState(); sendStatusJson(); });
  server.on("/api/outlet/2/off", HTTP_OPTIONS, handleOptions);

  server.on("/api/all/on", HTTP_POST, []() { digitalWrite(PIN_LED_1, HIGH); digitalWrite(PIN_LED_2, HIGH); publishOutletState(); sendStatusJson(); });
  server.on("/api/all/on", HTTP_OPTIONS, handleOptions);

  server.on("/api/all/off", HTTP_POST, []() { digitalWrite(PIN_LED_1, LOW); digitalWrite(PIN_LED_2, LOW); publishOutletState(); sendStatusJson(); });
  server.on("/api/all/off", HTTP_OPTIONS, handleOptions);

  server.begin();
  httpServerStarted = true;
  Serial.println("[HTTP] Optional server started on port 80.");
}

void beginWifiConnect(const String& ssid, const String& password) {
  WiFi.mode(WIFI_STA);
  WiFi.persistent(false);
  WiFi.setAutoReconnect(true);
  WiFi.disconnect(false);
  WiFi.begin(ssid.c_str(), password.c_str());

  hasSavedWifi = true;
  wifiConnecting = true;
  wifiWasConnected = false;
  wifiConnectStartMs = millis();
  updateBleWifiStatus(buildBleStatusJson("connecting"));
  Serial.printf("[WiFi] Connecting to network %s...\n", ssid.c_str());
}

// ---------------------------------------------------------------------------
// BLE Callbacks (Non-Blocking)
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

class OutletCommandCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    String cmd = String(pCharacteristic->getValue().c_str());
    cmd.trim();

    if (cmd == "OUTLET1_ON") {
      pendingOutletCmd = CMD_OUTLET1_ON;
    } else if (cmd == "OUTLET1_OFF") {
      pendingOutletCmd = CMD_OUTLET1_OFF;
    } else if (cmd == "OUTLET2_ON") {
      pendingOutletCmd = CMD_OUTLET2_ON;
    } else if (cmd == "OUTLET2_OFF") {
      pendingOutletCmd = CMD_OUTLET2_OFF;
    } else if (cmd == "ALL_ON") {
      pendingOutletCmd = CMD_ALL_ON;
    } else if (cmd == "ALL_OFF") {
      pendingOutletCmd = CMD_ALL_OFF;
    } else {
      Serial.printf("[BLE] Ignored malformed command: %s\n", cmd.c_str());
    }
  }
};

class WifiConfigCallbacks : public BLECharacteristicCallbacks {
  void onWrite(BLECharacteristic* pCharacteristic) override {
    String raw = String(pCharacteristic->getValue().c_str());
    String ssid = extractJsonField(raw, "ssid");
    String pass = extractJsonField(raw, "password");
    if (ssid.length() == 0) {
      updateBleWifiStatus(buildBleStatusJson("failed", "", "Missing SSID"));
      return;
    }
    pendingSsid = ssid;
    pendingPassword = pass;
    pendingWifiConnect = true;
  }
};

void setup() {
  Serial.begin(115200);

  // Initialize both logical outlet outputs to OFF BEFORE starting BLE/Wi-Fi.
  setLogicalOutlet(PIN_LED_1, false);
  setLogicalOutlet(PIN_LED_2, false);
  pinMode(PIN_LED_1, OUTPUT);
  pinMode(PIN_LED_2, OUTPUT);
  setLogicalOutlet(PIN_LED_1, false);
  setLogicalOutlet(PIN_LED_2, false);

  Serial.printf("[Boot] NexSocket Firmware v%s\n", FIRMWARE_VERSION);

  initDeviceIdentity();

  // Initialize BLE GATT Server (Primary Control + Optional Wi-Fi Provisioning).
  BLEDevice::init(deviceName.c_str());
  BLEDevice::setMTU(185);
  BLEServer* pServer = BLEDevice::createServer();
  pServer->setCallbacks(new ServerCallbacks());

  BLEService* pService = pServer->createService(SERVICE_UUID);

  // Primary Outlet Command Characteristic (Write)
  BLECharacteristic* pOutletCommandChar = pService->createCharacteristic(
    OUTLET_COMMAND_CHAR_UUID,
    BLECharacteristic::PROPERTY_WRITE
  );
  pOutletCommandChar->setCallbacks(new OutletCommandCallbacks());

  // Primary Outlet State Characteristic (Read + Notify)
  pOutletStateChar = pService->createCharacteristic(
    OUTLET_STATE_CHAR_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pOutletStateChar->addDescriptor(new BLE2902());
  publishOutletState();

  // Optional Wi-Fi Config Characteristic (Write)
  BLECharacteristic* pConfigChar = pService->createCharacteristic(
    WIFI_CONFIG_CHAR_UUID,
    BLECharacteristic::PROPERTY_WRITE
  );
  pConfigChar->setCallbacks(new WifiConfigCallbacks());

  // Optional Wi-Fi Status Characteristic (Read + Notify)
  pWifiStatusChar = pService->createCharacteristic(
    WIFI_STATUS_CHAR_UUID,
    BLECharacteristic::PROPERTY_READ | BLECharacteristic::PROPERTY_NOTIFY
  );
  pWifiStatusChar->addDescriptor(new BLE2902());
  updateBleWifiStatus(buildBleStatusJson("unconfigured"));

  pService->start();
  BLEAdvertising* pAdvertising = BLEDevice::getAdvertising();
  pAdvertising->addServiceUUID(SERVICE_UUID);
  pAdvertising->setScanResponse(true);
  BLEDevice::startAdvertising();
  Serial.printf("[BLE] Advertising as %s\n", deviceName.c_str());

  // Optional Wi-Fi: only connect if credentials were previously saved.
  prefs.begin("nexsocket", true);
  String savedSsid = prefs.getString("ssid", "");
  String savedPass = prefs.getString("pass", "");
  prefs.end();

  if (savedSsid.length() > 0) {
    beginWifiConnect(savedSsid, savedPass);
  }
}

void loop() {
  // Process BLE outlet commands safely outside the BLE callback.
  if (pendingOutletCmd != CMD_NONE) {
    OutletCommandType cmd = pendingOutletCmd;
    pendingOutletCmd = CMD_NONE;

    switch (cmd) {
      case CMD_OUTLET1_ON:
        setLogicalOutlet(PIN_LED_1, true);
        break;
      case CMD_OUTLET1_OFF:
        setLogicalOutlet(PIN_LED_1, false);
        break;
      case CMD_OUTLET2_ON:
        setLogicalOutlet(PIN_LED_2, true);
        break;
      case CMD_OUTLET2_OFF:
        setLogicalOutlet(PIN_LED_2, false);
        break;
      case CMD_ALL_ON:
        setLogicalOutlet(PIN_LED_1, true);
        setLogicalOutlet(PIN_LED_2, true);
        break;
      case CMD_ALL_OFF:
        setLogicalOutlet(PIN_LED_1, false);
        setLogicalOutlet(PIN_LED_2, false);
        break;
      default:
        break;
    }
    publishOutletState();
  }

  // Optional Wi-Fi provisioning & reconnect loop (never blocks BLE).
  if (pendingWifiConnect) {
    pendingWifiConnect = false;
    prefs.begin("nexsocket", false);
    prefs.putString("ssid", pendingSsid);
    prefs.putString("pass", pendingPassword);
    prefs.end();
    beginWifiConnect(pendingSsid, pendingPassword);
  }

  wl_status_t st = WiFi.status();

  if (wifiConnecting) {
    if (st == WL_CONNECTED) {
      wifiConnecting = false;
      wifiWasConnected = true;
      String ip = WiFi.localIP().toString();
      Serial.printf("[WiFi] Connected! IP: %s\n", ip.c_str());
      updateBleWifiStatus(buildBleStatusJson("connected", ip));
      startHttpServer();
    } else if (millis() - wifiConnectStartMs > WIFI_CONNECT_TIMEOUT_MS) {
      wifiConnecting = false;
      Serial.println("[WiFi] Connection timed out (BLE remains active).");
      updateBleWifiStatus(buildBleStatusJson("failed", "", "Wi-Fi connection timed out"));
    }
  } else if (hasSavedWifi) {
    if (st == WL_CONNECTED && !wifiWasConnected) {
      wifiWasConnected = true;
      String ip = WiFi.localIP().toString();
      Serial.printf("[WiFi] Reconnected! IP: %s\n", ip.c_str());
      updateBleWifiStatus(buildBleStatusJson("connected", ip));
      startHttpServer();
    } else if (st != WL_CONNECTED && wifiWasConnected) {
      wifiWasConnected = false;
      Serial.println("[WiFi] Connection lost; BLE remains active.");
      updateBleWifiStatus(buildBleStatusJson("connecting"));
    }
  }

  if (httpServerStarted) {
    server.handleClient();
  }
}
