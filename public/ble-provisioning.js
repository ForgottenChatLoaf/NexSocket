/**
 * NexSocket BLE Control & Optional Wi-Fi Provisioning Client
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

  function isValidOutletState(parsed) {
    return Boolean(
      parsed &&
        typeof parsed.outlet1 === 'boolean' &&
        typeof parsed.outlet2 === 'boolean'
    );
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

    this._boundOutletNotify = this._handleOutletNotify.bind(this);
    this._boundWifiNotify = this._handleWifiNotify.bind(this);
    this._boundDisconnect = this._handleDisconnect.bind(this);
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

  BleController.prototype._connectDevice = async function (device) {
    this.device = device;
    this.device.removeEventListener('gattserverdisconnected', this._boundDisconnect);
    this.device.addEventListener('gattserverdisconnected', this._boundDisconnect);

    var deviceLabel = device.name || 'NexSocket_01';
    this._emitState('Device Found', deviceLabel);
    this._emitStep({
      deviceName: deviceLabel,
      selected: 'Done',
      gatt: 'Connecting',
      controlCheck: 'Pending',
    });

    try {
      this.server = await device.gatt.connect();
    } catch (gattErr) {
      var gattMsg = 'Could not connect to the ESP32 GATT server. Move closer and try again.';
      this._emitStep({ deviceName: deviceLabel, selected: 'Done', gatt: 'Failed', controlCheck: 'Pending' });
      this._emitState('Connection Error', gattMsg, 'GATT_FAILED');
      throw new Error(gattMsg);
    }

    var service;
    try {
      service = await this.server.getPrimaryService(SERVICE_UUID);
      this.outletCommandChar = await service.getCharacteristic(OUTLET_COMMAND_CHAR_UUID);
      this.outletStateChar = await service.getCharacteristic(OUTLET_STATE_CHAR_UUID);
    } catch (svcErr) {
      var svcMsg = 'Required NexSocket BLE control service is unavailable on this device.';
      this._emitStep({ deviceName: deviceLabel, selected: 'Done', gatt: 'Failed', controlCheck: 'Pending' });
      this._emitState('Connection Error', svcMsg, 'SERVICE_UNAVAILABLE');
      throw new Error(svcMsg);
    }

    this._emitStep({
      deviceName: deviceLabel,
      selected: 'Done',
      gatt: 'Done',
      controlCheck: 'Checking',
    });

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
      this._emitStep({ deviceName: deviceLabel, selected: 'Done', gatt: 'Done', controlCheck: 'Failed' });
      this._emitState('Connection Error', stateMsg, 'STATE_READ_FAILED');
      throw new Error(stateMsg);
    }

    // Optional Wi-Fi provisioning characteristics (never block BLE control if absent)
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

    this._emitStep({
      deviceName: deviceLabel,
      selected: 'Done',
      gatt: 'Done',
      controlCheck: 'Done',
    });

    if (this.onOutletState) {
      this.onOutletState(outletState);
    }
    if (wifiStatus && this.onWifiStatus) {
      this.onWifiStatus(wifiStatus);
    }

    this._emitState('Online', 'Bluetooth control ready.');
    return {
      deviceName: deviceLabel,
      bleDeviceId: device.id || '',
      outletState: outletState,
      wifiStatus: wifiStatus,
    };
  };

  BleController.prototype.pair = async function () {
    var compat = this.checkCompatibility();
    if (!compat.supported) {
      this._emitState('Connection Error', compat.reason, compat.code);
      throw new Error(compat.reason);
    }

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

    this._emitState('Searching for Device', 'Select your NexSocket ESP32 in the browser prompt.');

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

    return this._connectDevice(device);
  };

  /**
   * Attempt reconnection to a previously authorized BLE device (if browser supports getDevices()).
   * Matches browser-assigned bleDeviceId first, falling back to device name, then verifies ESP32 deviceId.
   */
  BleController.prototype.tryAutoReconnect = async function (savedRecord) {
    var compat = this.checkCompatibility();
    if (!compat.supported || typeof navigator.bluetooth.getDevices !== 'function') {
      return null;
    }

    var targetDeviceId = typeof savedRecord === 'string' ? savedRecord : (savedRecord && savedRecord.deviceId) || '';
    var targetBleId = typeof savedRecord === 'object' && savedRecord ? (savedRecord.bleDeviceId || '') : '';

    var devices = await navigator.bluetooth.getDevices();
    if (!devices || devices.length === 0) {
      return null;
    }

    var candidate = null;
    if (targetBleId) {
      for (var i = 0; i < devices.length; i += 1) {
        if (devices[i].id === targetBleId) {
          candidate = devices[i];
          break;
        }
      }
    }
    if (!candidate) {
      for (var j = 0; j < devices.length; j += 1) {
        if (devices[j].name && devices[j].name.indexOf('NexSocket') === 0) {
          candidate = devices[j];
          break;
        }
      }
    }

    if (!candidate) {
      return null;
    }

    var result = await this._connectDevice(candidate);
    if (targetDeviceId && result.outletState.deviceId && result.outletState.deviceId !== targetDeviceId) {
      this.disconnect();
      throw new Error('Connected BLE device ID does not match saved device.');
    }
    return result;
  };

  BleController.prototype.sendOutletCommand = async function (command) {
    if (!this.isConnected()) {
      throw new Error('ESP32 is not connected over Bluetooth.');
    }
    if (VALID_COMMANDS.indexOf(command) === -1) {
      throw new Error('Invalid outlet command: ' + command);
    }
    if (!textEncoder) {
      throw new Error('TextEncoder is not available in this browser.');
    }

    var payload = textEncoder.encode(command);
    if (this.outletCommandChar.writeValueWithResponse) {
      await this.outletCommandChar.writeValueWithResponse(payload);
    } else {
      await this.outletCommandChar.writeValue(payload);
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
    if (this.device && this.device.gatt && this.device.gatt.connected) {
      this.device.gatt.disconnect();
    }
  };

  BleController.prototype._handleOutletNotify = function (event) {
    var parsed = decodeOutletState(event.target.value);
    if (isValidOutletState(parsed) && this.onOutletState) {
      this.onOutletState(parsed);
    }
  };

  BleController.prototype._handleWifiNotify = function (event) {
    var parsed = decodeJson(event.target.value);
    if (parsed && this.onWifiStatus) {
      this.onWifiStatus(parsed);
    }
  };

  BleController.prototype._handleDisconnect = function () {
    this.server = null;
    this.outletCommandChar = null;
    this.outletStateChar = null;
    this.wifiConfigChar = null;
    this.wifiStatusChar = null;
    this._emitState('Offline', 'Bluetooth device disconnected.', 'DISCONNECTED');
  };

  global.NexSocketBleProvisioning = {
    SERVICE_UUID: SERVICE_UUID,
    OUTLET_COMMAND_CHAR_UUID: OUTLET_COMMAND_CHAR_UUID,
    OUTLET_STATE_CHAR_UUID: OUTLET_STATE_CHAR_UUID,
    WIFI_CONFIG_CHAR_UUID: WIFI_CONFIG_CHAR_UUID,
    WIFI_STATUS_CHAR_UUID: WIFI_STATUS_CHAR_UUID,
    COMMANDS: VALID_COMMANDS,
    CLIENT: new BleController(),
  };
})(window);
