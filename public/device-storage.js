/**
 * NexSocket Browser Remembered Device Storage
 * Distinguishes ESP32 hardware identity (deviceId, e.g. NXS-B697) from
 * Web Bluetooth's browser-generated identifier (bleDeviceId).
 * Wi-Fi credentials are NEVER stored in the browser.
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'nexsocket_remembered_device';

  function load() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || typeof parsed.deviceId !== 'string' || !parsed.deviceId) {
        return null;
      }
      return {
        deviceId: parsed.deviceId,
        bleDeviceId: parsed.bleDeviceId || '',
        deviceName: parsed.deviceName || 'NexSocket_01',
        lastIp: parsed.lastIp || '',
        hostname: parsed.hostname || '',
        lastConnectedAt: parsed.lastConnectedAt || '',
      };
    } catch (e) {
      return null;
    }
  }

  function save(device) {
    if (!device || !device.deviceId) {
      return null;
    }
    var record = {
      deviceId: String(device.deviceId),
      bleDeviceId: String(device.bleDeviceId || ''),
      deviceName: String(device.deviceName || 'NexSocket_01'),
      lastIp: String(device.lastIp || ''),
      hostname: String(device.hostname || ''),
      lastConnectedAt: device.lastConnectedAt || new Date().toISOString(),
    };
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(record));
    } catch (e) {
      // Ignore quota/private-mode storage errors; in-memory state still works.
    }
    return record;
  }

  function clear() {
    try {
      global.localStorage.removeItem(STORAGE_KEY);
    } catch (e) {
      // Ignore storage errors.
    }
  }

  global.NexSocketStorage = {
    load: load,
    save: save,
    clear: clear,
  };
})(window);
