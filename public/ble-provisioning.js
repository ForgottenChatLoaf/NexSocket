/**
 * NexSocket BLE Wi-Fi Provisioning Client
 * Uses the documented NexSocket GATT Service for initial device discovery and Wi-Fi setup.
 */
(function (global) {
  'use strict';

  var SERVICE_UUID = '12345678-1234-5678-1234-56789abcdef0';
  var WIFI_CONFIG_CHAR_UUID = '12345678-1234-5678-1234-56789abcdef3';
  var WIFI_STATUS_CHAR_UUID = '12345678-1234-5678-1234-56789abcdef4';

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

  function BleProvisioner() {
    this.device = null;
    this.server = null;
    this.configChar = null;
    this.statusChar = null;
    this.onStateChange = null;
    this.onWifiStatus = null;
    this._boundNotify = this._handleNotify.bind(this);
    this._boundDisconnect = this._handleDisconnect.bind(this);
  }

  BleProvisioner.prototype.checkCompatibility = function () {
    if (!global.isSecureContext) {
      return {
        supported: false,
        reason: 'Web Bluetooth requires HTTPS or localhost.',
      };
    }
    if (typeof navigator === 'undefined' || !navigator.bluetooth) {
      return {
        supported: false,
        reason:
          'Web Bluetooth is not supported in this browser (use Chrome on Android/Desktop or Edge on Desktop).',
      };
    }
    return { supported: true, reason: '' };
  };

  BleProvisioner.prototype._emitState = function (state, detail) {
    if (this.onStateChange) {
      this.onStateChange(state, detail || '');
    }
  };

  BleProvisioner.prototype.pair = async function () {
    var compat = this.checkCompatibility();
    if (!compat.supported) {
      this._emitState('Connection Error', compat.reason);
      throw new Error(compat.reason);
    }

    this._emitState('Searching for Device', 'Select your NexSocket ESP32 in the browser prompt.');

    try {
      var device = await navigator.bluetooth.requestDevice({
        filters: [
          { namePrefix: 'NexSocket' },
          { namePrefix: 'SMART_OUTLET' },
          { services: [SERVICE_UUID] },
        ],
        optionalServices: [SERVICE_UUID],
      });

      this.device = device;
      this.device.removeEventListener('gattserverdisconnected', this._boundDisconnect);
      this.device.addEventListener('gattserverdisconnected', this._boundDisconnect);
      this._emitState('Device Found', device.name || 'NexSocket ESP32');

      this.server = await device.gatt.connect();
      var service = await this.server.getPrimaryService(SERVICE_UUID);
      this.configChar = await service.getCharacteristic(WIFI_CONFIG_CHAR_UUID);
      this.statusChar = await service.getCharacteristic(WIFI_STATUS_CHAR_UUID);

      this.statusChar.removeEventListener('characteristicvaluechanged', this._boundNotify);
      this.statusChar.addEventListener('characteristicvaluechanged', this._boundNotify);
      await this.statusChar.startNotifications();

      this._emitState('Bluetooth Connected', 'Checking ESP32 Wi-Fi status...');

      var initialView = await this.statusChar.readValue();
      var initialStatus = decodeJson(initialView);
      if (initialStatus && this.onWifiStatus) {
        this.onWifiStatus(initialStatus);
      }

      return initialStatus || { state: 'unconfigured' };
    } catch (err) {
      if (err && err.name === 'NotFoundError') {
        var cancelMsg = 'Pairing cancelled. Select Pair Device to try again.';
        this._emitState('Pairing Cancelled', cancelMsg);
        throw new Error(cancelMsg);
      }
      var msg = err && err.message ? err.message : 'BLE pairing failed.';
      this._emitState('Connection Error', msg);
      throw new Error(msg);
    }
  };

  BleProvisioner.prototype.sendWifiCredentials = async function (ssid, password) {
    if (!this.configChar || !this.device || !this.device.gatt.connected) {
      throw new Error('ESP32 is not connected over Bluetooth.');
    }
    if (!textEncoder) {
      throw new Error('TextEncoder is not available in this browser.');
    }

    var payload = textEncoder.encode(JSON.stringify({ ssid: ssid, password: password }));
    if (this.configChar.writeValueWithResponse) {
      await this.configChar.writeValueWithResponse(payload);
    } else {
      await this.configChar.writeValue(payload);
    }
  };

  BleProvisioner.prototype._handleNotify = function (event) {
    var parsed = decodeJson(event.target.value);
    if (parsed && this.onWifiStatus) {
      this.onWifiStatus(parsed);
    }
  };

  BleProvisioner.prototype._handleDisconnect = function () {
    this.server = null;
    this.configChar = null;
    this.statusChar = null;
    this._emitState('Not Connected', 'Bluetooth connection closed.');
  };

  global.NexSocketBleProvisioning = {
    CLIENT: new BleProvisioner(),
  };
})(window);
