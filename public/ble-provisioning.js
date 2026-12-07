/**
 * NexSocket BLE Control, Auto-Reconnection, and Optional Wi-Fi Client
 * Primary transport: Phone browser -> BLE -> ESP32 -> GPIO outputs.
 */
(function (global) {
  'use strict';

  var SERVICE_UUID = '12345678-1234-5678-1234-56789abcdef0';
  var OUTLET_COMMAND_CHAR_UUID = '12345678-1234-5678-1234-56789abcdef1';
  var OUTLET_STATE_CHAR_UUID = '12345678-1234-5678-1234-56789abcdef2';
  var WIFI_CONFIG_CHAR_UUID = '12345678-1234-5678-1234-56789abcdef3';
  var WIFI_STATUS_CHAR_UUID = '12345678-1234-5678-1234-56789abcdef4';

  var VALID_COMMANDS = [
    'OUTLET1_ON',
    'OUTLET1_OFF',
    'OUTLET2_ON',
    'OUTLET2_OFF',
    'ALL_ON',
    'ALL_OFF',
  ];

  var EXPECTED_COMMAND_STATE = {
    OUTLET1_ON: { outlet1: true },
    OUTLET1_OFF: { outlet1: false },
    OUTLET2_ON: { outlet2: true },
    OUTLET2_OFF: { outlet2: false },
    ALL_ON: { outlet1: true, outlet2: true },
    ALL_OFF: { outlet1: false, outlet2: false },
  };

  var COMMAND_TIMEOUT_MS = 4000;
  var MISSED_NOTIFY_READ_MS = 1500;
  var BACKOFF_DELAYS_MS = [1000, 2000, 4000, 8000, 15000, 30000];

  var textEncoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
  var textDecoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

  function decodeJson(dataView) {
    if (!dataView || dataView.byteLength === 0 || !textDecoder) {
      return null;
    }
    try {
      var text = textDecoder.decode(dataView);
      return JSON.parse(text);
    } catch (e) {
      return null;
    }
  }

  function isValidOutletState(parsed) {
    return Boolean(
      parsed &&
        typeof parsed.outlet1 === 'boolean' &&
        typeof parsed.outlet2 === 'boolean'
    );
  }

  /**
   * Decode compact "NXS-XXXX|0|1" payload (<= 20 bytes, single-packet BLE MTU safe)
   * or JSON fallback {"deviceId":"...","outlet1":bool,"outlet2":bool}.
   */
  function decodeOutletState(dataView) {
    if (!dataView || dataView.byteLength === 0 || !textDecoder) {
      return null;
    }
    var raw = textDecoder.decode(dataView).trim();
    if (!raw) {
      return null;
    }
    if (raw.charAt(0) === '{') {
      var json = decodeJson(dataView);
      return isValidOutletState(json) ? json : null;
    }
    var parts = raw.split('|');
    if (parts.length !== 3) {
      return null;
    }
    var o1 = parts[1];
    var o2 = parts[2];
    if ((o1 !== '0' && o1 !== '1') || (o2 !== '0' && o2 !== '1')) {
      return null;
    }
    return {
      deviceId: parts[0],
      outlet1: o1 === '1',
      outlet2: o2 === '1',
    };
  }

  function BleController() {
    this.device = null;
    this.server = null;
    this.outletCommandChar = null;
    this.outletStateChar = null;
    this.wifiConfigChar = null;
    this.wifiStatusChar = null;

    this.onStateChange = null;
    this.onStepProgress = null;
    this.onOutletState = null;
    this.onWifiStatus = null;

    this._isConnecting = false;
    this._commandInFlight = false;
    this._pendingConfirm = null;
    this._intentionalDisconnect = false;
    this._reconnectAttempt = 0;
    this._reconnectTimer = null;
    this._pausedForVisibility = false;
    this._expectedDeviceId = '';

    this._boundOutletNotify = this._handleOutletNotify.bind(this);
    this._boundWifiNotify = this._handleWifiNotify.bind(this);
    this._boundDisconnect = this._handleDisconnect.bind(this);
    this._boundVisibility = this._handleVisibilityChange.bind(this);

    if (typeof document !== 'undefined' && document.addEventListener) {
      document.addEventListener('visibilitychange', this._boundVisibility);
    }
  }

  BleController.prototype.checkCompatibility = function () {
    if (!global.isSecureContext) {
      return {
        supported: false,
        code: 'INSECURE_CONTEXT',
        reason: 'Web Bluetooth requires a secure HTTPS connection (or localhost).',
      };
    }
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      return {
        supported: false,
        code: 'UNSUPPORTED_BROWSER',
        reason:
          'Web Bluetooth is not supported in this browser. Use Chrome on Android/Desktop or Edge on Desktop.',
      };
    }
    return { supported: true, code: 'OK', reason: '' };
  };

  BleController.prototype.isConnected = function () {
    return Boolean(
      this.device &&
        this.device.gatt &&
        this.device.gatt.connected &&
        this.outletCommandChar &&
        this.outletStateChar
    );
  };

  BleController.prototype._emitState = function (state, detail, code) {
    if (this.onStateChange) {
      this.onStateChange(state, detail || '', code || '');
    }
  };

  BleController.prototype._emitStep = function (stepData) {
    if (this.onStepProgress) {
      this.onStepProgress(stepData);
    }
  };

  BleController.prototype._clearGattRefs = function () {
    if (this.outletStateChar) {
      try {
        this.outletStateChar.removeEventListener('characteristicvaluechanged', this._boundOutletNotify);
      } catch (e) {}
    }
    if (this.wifiStatusChar) {
      try {
        this.wifiStatusChar.removeEventListener('characteristicvaluechanged', this._boundWifiNotify);
      } catch (e) {}
    }
    this.server = null;
    this.outletCommandChar = null;
    this.outletStateChar = null;
    this.wifiConfigChar = null;
    this.wifiStatusChar = null;
  };

  BleController.prototype.cancelReconnect = function () {
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    this._reconnectAttempt = 0;
    this._pausedForVisibility = false;
  };

  /**
   * Establish a fresh GATT session: connect -> rediscover service & characteristics ->
   * reattach notifications -> read actual outlet states.
   */
  BleController.prototype._connectDevice = async function (device, isReconnect) {
    if (this._isConnecting) {
      throw new Error('A Bluetooth connection attempt is already in progress.');
    }

    this._isConnecting = true;
    this._intentionalDisconnect = false;
    this._clearGattRefs();

    this.device = device;
    this.device.removeEventListener('gattserverdisconnected', this._boundDisconnect);
    this.device.addEventListener('gattserverdisconnected', this._boundDisconnect);

    var deviceLabel = device.name || 'NexSocket_01';

    try {
      if (!isReconnect) {
        this._emitState('Connecting', 'Connecting to ' + deviceLabel + '...');
        this._emitStep({
          deviceName: deviceLabel,
          selected: 'Done',
          gatt: 'Connecting',
          controlCheck: 'Pending',
        });
      }

      try {
        this.server = await device.gatt.connect();
      } catch (gattErr) {
        var gattMsg = 'Unable to reach your NexSocket. Check whether it is powered on and within Bluetooth range.';
        if (!isReconnect) {
          this._emitStep({ deviceName: deviceLabel, selected: 'Done', gatt: 'Failed', controlCheck: 'Pending' });
          this._emitState('Connection Error', gattMsg, 'GATT_FAILED');
        }
        throw new Error(gattMsg);
      }

      var service;
      try {
        service = await this.server.getPrimaryService(SERVICE_UUID);
        this.outletCommandChar = await service.getCharacteristic(OUTLET_COMMAND_CHAR_UUID);
        this.outletStateChar = await service.getCharacteristic(OUTLET_STATE_CHAR_UUID);
      } catch (svcErr) {
        var svcMsg = 'Required NexSocket BLE control service is unavailable on this device.';
        this._clearGattRefs();
        if (!isReconnect) {
          this._emitStep({ deviceName: deviceLabel, selected: 'Done', gatt: 'Failed', controlCheck: 'Pending' });
          this._emitState('Connection Error', svcMsg, 'SERVICE_UNAVAILABLE');
        }
        throw new Error(svcMsg);
      }

      if (!isReconnect) {
        this._emitStep({
          deviceName: deviceLabel,
          selected: 'Done',
          gatt: 'Done',
          controlCheck: 'Checking',
        });
      } else {
        this._emitState('Reconnecting', 'Connected again. Synchronizing outlet status...');
      }

      var outletState;
      try {
        this.outletStateChar.removeEventListener('characteristicvaluechanged', this._boundOutletNotify);
        this.outletStateChar.addEventListener('characteristicvaluechanged', this._boundOutletNotify);
        await this.outletStateChar.startNotifications();

        var stateView = await this.outletStateChar.readValue();
        outletState = decodeOutletState(stateView);
        if (!isValidOutletState(outletState)) {
          throw new Error('ESP32 returned invalid outlet state format.');
        }
      } catch (stateErr) {
        var stateMsg = stateErr && stateErr.message ? stateErr.message : 'Failed to read outlet states.';
        this._clearGattRefs();
        if (!isReconnect) {
          this._emitStep({ deviceName: deviceLabel, selected: 'Done', gatt: 'Done', controlCheck: 'Failed' });
          this._emitState('Connection Error', stateMsg, 'STATE_READ_FAILED');
        }
        throw new Error(stateMsg);
      }

      if (this._expectedDeviceId && outletState.deviceId && outletState.deviceId !== this._expectedDeviceId) {
        this._intentionalDisconnect = true;
        this._clearGattRefs();
        if (device.gatt && device.gatt.connected) {
          device.gatt.disconnect();
        }
        throw new Error('Connected BLE device ID does not match saved device.');
      }

      if (outletState.deviceId) {
        this._expectedDeviceId = outletState.deviceId;
      }

      // Optional Wi-Fi provisioning characteristics (never block BLE control)
      var wifiStatus = null;
      try {
        this.wifiConfigChar = await service.getCharacteristic(WIFI_CONFIG_CHAR_UUID);
        this.wifiStatusChar = await service.getCharacteristic(WIFI_STATUS_CHAR_UUID);
        this.wifiStatusChar.removeEventListener('characteristicvaluechanged', this._boundWifiNotify);
        this.wifiStatusChar.addEventListener('characteristicvaluechanged', this._boundWifiNotify);
        await this.wifiStatusChar.startNotifications();
        wifiStatus = decodeJson(await this.wifiStatusChar.readValue());
      } catch (wifiErr) {
        this.wifiConfigChar = null;
        this.wifiStatusChar = null;
      }

      this.cancelReconnect();

      if (!isReconnect) {
        this._emitStep({
          deviceName: deviceLabel,
          selected: 'Done',
          gatt: 'Done',
          controlCheck: 'Done',
        });
      }

      if (this.onOutletState) {
        this.onOutletState(outletState);
      }
      if (wifiStatus && this.onWifiStatus) {
        this.onWifiStatus(wifiStatus);
      }

      this._emitState('Connected', 'Bluetooth control is ready.', isReconnect ? 'RECONNECTED' : 'CONNECTED');
      return {
        deviceName: deviceLabel,
        bleDeviceId: device.id || '',
        outletState: outletState,
        wifiStatus: wifiStatus,
      };
    } finally {
      this._isConnecting = false;
    }
  };

  BleController.prototype.pair = async function () {
    var compat = this.checkCompatibility();
    if (!compat.supported) {
      this._emitState('Connection Error', compat.reason, compat.code);
      throw new Error(compat.reason);
    }

    if (this._isConnecting) {
      throw new Error('A Bluetooth connection attempt is already in progress.');
    }

    this.cancelReconnect();

    if (typeof navigator.bluetooth.getAvailability === 'function') {
      try {
        var available = await navigator.bluetooth.getAvailability();
        if (!available) {
          var unavailMsg = 'Bluetooth is unavailable or turned off on this device.';
          this._emitState('Connection Error', unavailMsg, 'BLUETOOTH_UNAVAILABLE');
          throw new Error(unavailMsg);
        }
      } catch (availErr) {
        if (availErr && availErr.message && availErr.message.indexOf('Bluetooth is unavailable') === 0) {
          throw availErr;
        }
      }
    }

    this._emitState('Connecting', 'Select your NexSocket ESP32 in the browser prompt.');

    var device;
    try {
      device = await navigator.bluetooth.requestDevice({
        filters: [
          { namePrefix: 'NexSocket' },
          { namePrefix: 'SMART_OUTLET' },
          { services: [SERVICE_UUID] },
        ],
        optionalServices: [SERVICE_UUID],
      });
    } catch (err) {
      if (err && err.name === 'NotFoundError') {
        var cancelMsg = 'Pairing cancelled. No device was selected.';
        this._emitState('Pairing Cancelled', cancelMsg, 'USER_CANCELLED');
        throw new Error(cancelMsg);
      }
      var reqMsg = err && err.message ? err.message : 'Bluetooth discovery failed.';
      this._emitState('Connection Error', reqMsg, 'DISCOVERY_FAILED');
      throw new Error(reqMsg);
    }

    this._expectedDeviceId = '';
    return this._connectDevice(device, false);
  };

  BleController.prototype._findAuthorizedDevice = async function (savedRecord) {
    if (this.device) {
      return this.device;
    }
    var compat = this.checkCompatibility();
    if (!compat.supported || typeof navigator.bluetooth.getDevices !== 'function') {
      return null;
    }

    var targetBleId = typeof savedRecord === 'object' && savedRecord ? (savedRecord.bleDeviceId || '') : '';
    var devices = await navigator.bluetooth.getDevices();
    if (!devices || devices.length === 0) {
      return null;
    }

    if (targetBleId) {
      for (var i = 0; i < devices.length; i += 1) {
        if (devices[i].id === targetBleId) {
          return devices[i];
        }
      }
    }

    for (var j = 0; j < devices.length; j += 1) {
      if (devices[j].name && devices[j].name.indexOf('NexSocket') === 0) {
        return devices[j];
      }
    }

    return null;
  };

  /**
   * Attempt one-shot reconnection using previously authorized BluetoothDevice (in memory or getDevices()).
   * Never calls requestDevice().
   */
  BleController.prototype.reconnect = async function (savedRecord) {
    if (this.isConnected()) {
      return null;
    }
    if (this._isConnecting) {
      return null;
    }

    if (savedRecord && savedRecord.deviceId) {
      this._expectedDeviceId = savedRecord.deviceId;
    }

    var targetDevice = await this._findAuthorizedDevice(savedRecord);
    if (!targetDevice) {
      return null;
    }

    this._emitState('Reconnecting', 'Trying to reconnect to ' + (targetDevice.name || 'NexSocket_01') + '...');
    return this._connectDevice(targetDevice, true);
  };

  BleController.prototype.tryAutoReconnect = function (savedRecord) {
    return this.reconnect(savedRecord);
  };

  BleController.prototype._scheduleReconnect = function () {
    if (this._intentionalDisconnect || this.isConnected() || this._reconnectTimer) {
      return;
    }

    if (!this.device) {
      this._emitState('Offline', 'Automatic reconnection failed. Tap Reconnect to try again.', 'RECONNECT_EXHAUSTED');
      return;
    }

    if (this._reconnectAttempt >= BACKOFF_DELAYS_MS.length) {
      this._emitState(
        'Offline',
        'Automatic reconnection failed. Tap Reconnect to try again.',
        'RECONNECT_EXHAUSTED'
      );
      return;
    }

    if (typeof document !== 'undefined' && document.hidden) {
      this._pausedForVisibility = true;
      return;
    }

    var delayMs = BACKOFF_DELAYS_MS[this._reconnectAttempt];
    this._reconnectAttempt += 1;

    var self = this;
    this._emitState(
      'Reconnecting',
      'Connection lost. Trying to reconnect... (attempt ' + self._reconnectAttempt + ' of ' + BACKOFF_DELAYS_MS.length + ')',
      'RECONNECT_SCHEDULED'
    );

    this._reconnectTimer = setTimeout(function () {
      self._reconnectTimer = null;
      self._runScheduledReconnect();
    }, delayMs);
  };

  BleController.prototype._runScheduledReconnect = async function () {
    if (this._intentionalDisconnect || this.isConnected()) {
      return;
    }
    if (typeof document !== 'undefined' && document.hidden) {
      this._pausedForVisibility = true;
      return;
    }

    try {
      await this._connectDevice(this.device, true);
    } catch (err) {
      if (!this._intentionalDisconnect && !this.isConnected()) {
        this._scheduleReconnect();
      }
    }
  };

  BleController.prototype._handleVisibilityChange = function () {
    if (typeof document === 'undefined' || document.hidden) {
      return;
    }
    if (this._pausedForVisibility && !this._intentionalDisconnect && !this.isConnected() && this.device) {
      this._pausedForVisibility = false;
      this._runScheduledReconnect();
    }
  };

  BleController.prototype.getReconnectAttempts = function () {
    return this._reconnectAttempt;
  };

  BleController.prototype._rejectPendingCommand = function (reason) {
    if (this._pendingConfirm) {
      var rejectFn = this._pendingConfirm.reject;
      rejectFn(new Error(reason));
    }
  };

  BleController.prototype._matchesExpected = function (state, expected) {
    if (!state || !expected) return false;
    if (typeof expected.outlet1 === 'boolean' && state.outlet1 !== expected.outlet1) {
      return false;
    }
    if (typeof expected.outlet2 === 'boolean' && state.outlet2 !== expected.outlet2) {
      return false;
    }
    return true;
  };

  /**
   * Send an outlet command and wait for ESP32 confirmation via BLE notification
   * (with a single read fallback if a notification is missed).
   * Serializes commands and rejects overlapping or disconnected calls.
   */
  BleController.prototype.sendOutletCommand = async function (command, timeoutMs) {
    if (!this.isConnected()) {
      throw new Error('ESP32 is not connected over Bluetooth.');
    }
    if (VALID_COMMANDS.indexOf(command) === -1) {
      throw new Error('Invalid outlet command: ' + command);
    }
    if (this._commandInFlight) {
      throw new Error('Another outlet command is still in progress.');
    }
    if (!textEncoder) {
      throw new Error('TextEncoder is not available in this browser.');
    }

    var expected = EXPECTED_COMMAND_STATE[command];
    var effectiveTimeout = typeof timeoutMs === 'number' ? timeoutMs : COMMAND_TIMEOUT_MS;
    var payload = textEncoder.encode(command);
    var self = this;

    this._commandInFlight = true;

    try {
      return await new Promise(function (resolve, reject) {
        var settled = false;
        var timeoutTimer = null;
        var fallbackTimer = null;

        function cleanup() {
          settled = true;
          if (timeoutTimer) clearTimeout(timeoutTimer);
          if (fallbackTimer) clearTimeout(fallbackTimer);
          if (self._pendingConfirm && self._pendingConfirm.resolve === onResolve) {
            self._pendingConfirm = null;
          }
        }

        function onResolve(confirmedState) {
          if (settled) return;
          cleanup();
          resolve(confirmedState);
        }

        function onReject(err) {
          if (settled) return;
          cleanup();
          reject(err);
        }

        self._pendingConfirm = {
          expected: expected,
          resolve: onResolve,
          reject: onReject,
          cleanup: cleanup,
        };

        timeoutTimer = setTimeout(function () {
          onReject(new Error('Command timed out waiting for ESP32 confirmation.'));
        }, effectiveTimeout);

        fallbackTimer = setTimeout(async function () {
          if (settled || !self.isConnected() || !self.outletStateChar) return;
          try {
            var view = await self.outletStateChar.readValue();
            var readState = decodeOutletState(view);
            if (isValidOutletState(readState) && self._matchesExpected(readState, expected)) {
              if (self.onOutletState) {
                self.onOutletState(readState);
              }
              onResolve(readState);
            }
          } catch (e) {
            // Let timeout or disconnect handler reject cleanly.
          }
        }, Math.min(MISSED_NOTIFY_READ_MS, Math.max(200, effectiveTimeout - 100)));

        var writePromise = self.outletCommandChar.writeValueWithResponse
          ? self.outletCommandChar.writeValueWithResponse(payload)
          : self.outletCommandChar.writeValue(payload);

        writePromise.catch(function (writeErr) {
          onReject(new Error(writeErr && writeErr.message ? writeErr.message : 'BLE write failed.'));
        });
      });
    } finally {
      this._commandInFlight = false;
    }
  };

  BleController.prototype.sendWifiCredentials = async function (ssid, password) {
    if (!this.wifiConfigChar || !this.device || !this.device.gatt.connected) {
      throw new Error('Optional Wi-Fi provisioning service is not connected.');
    }
    if (!textEncoder) {
      throw new Error('TextEncoder is not available in this browser.');
    }

    var payload = textEncoder.encode(JSON.stringify({ ssid: ssid, password: password }));
    if (this.wifiConfigChar.writeValueWithResponse) {
      await this.wifiConfigChar.writeValueWithResponse(payload);
    } else {
      await this.wifiConfigChar.writeValue(payload);
    }
  };

  BleController.prototype.disconnect = function () {
    this._intentionalDisconnect = true;
    this.cancelReconnect();
    this._clearGattRefs();

    if (this.device && this.device.gatt && this.device.gatt.connected) {
      this.device.gatt.disconnect();
    } else {
      this._intentionalDisconnect = false;
      this._emitState('Disconnected', 'Device disconnected.', 'USER_DISCONNECTED');
    }
  };

  BleController.prototype._handleOutletNotify = function (event) {
    var parsed = decodeOutletState(event.target.value);
    if (isValidOutletState(parsed)) {
      if (this.onOutletState) {
        this.onOutletState(parsed);
      }
      if (this._pendingConfirm && this._matchesExpected(parsed, this._pendingConfirm.expected)) {
        this._pendingConfirm.resolve(parsed);
      }
    }
  };

  BleController.prototype._handleWifiNotify = function (event) {
    var parsed = decodeJson(event.target.value);
    if (parsed && this.onWifiStatus) {
      this.onWifiStatus(parsed);
    }
  };

  BleController.prototype._handleDisconnect = function () {
    this._rejectPendingCommand('Device disconnected while verifying command.');
    this._clearGattRefs();

    if (this._intentionalDisconnect) {
      this._intentionalDisconnect = false;
      this.cancelReconnect();
      this._emitState('Disconnected', 'Device disconnected.', 'USER_DISCONNECTED');
      return;
    }

    this._emitState('Reconnecting', 'Connection lost. Trying to reconnect...', 'UNEXPECTED_DISCONNECT');
    this._scheduleReconnect();
  };

  global.NexSocketBleProvisioning = {
    SERVICE_UUID: SERVICE_UUID,
    OUTLET_COMMAND_CHAR_UUID: OUTLET_COMMAND_CHAR_UUID,
    OUTLET_STATE_CHAR_UUID: OUTLET_STATE_CHAR_UUID,
    WIFI_CONFIG_CHAR_UUID: WIFI_CONFIG_CHAR_UUID,
    WIFI_STATUS_CHAR_UUID: WIFI_STATUS_CHAR_UUID,
    BACKOFF_DELAYS_MS: BACKOFF_DELAYS_MS.slice(),
    COMMANDS: VALID_COMMANDS,
    CLIENT: new BleController(),
  };
})(window);
