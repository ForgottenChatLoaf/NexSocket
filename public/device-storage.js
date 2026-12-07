/**
 * NexSocket Browser Device Management & Activity History Storage
 * Multi-device ready store keyed by ESP32 hardware deviceId (e.g. NXS-B697).
 * Distinguishes hardware deviceId from browser-assigned bleDeviceId.
 * Wi-Fi credentials are NEVER stored in the browser.
 */
(function (global) {
  'use strict';

  var STORAGE_KEY = 'nexsocket_devices_v1';
  var LEGACY_KEY = 'nexsocket_remembered_device';
  var MAX_HISTORY = 30;

  function readStore() {
    try {
      var raw = global.localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed.devices === 'object' && parsed.devices !== null) {
          return {
            activeDeviceId: parsed.activeDeviceId || '',
            devices: parsed.devices,
          };
        }
      }

      // Migrate legacy single-device record if present
      var legacyRaw = global.localStorage.getItem(LEGACY_KEY);
      if (legacyRaw) {
        var legacy = JSON.parse(legacyRaw);
        if (legacy && typeof legacy.deviceId === 'string' && legacy.deviceId) {
          var migrated = {
            activeDeviceId: legacy.deviceId,
            devices: {},
          };
          migrated.devices[legacy.deviceId] = normalizeDevice(legacy);
          writeStore(migrated);
          global.localStorage.removeItem(LEGACY_KEY);
          return migrated;
        }
      }
    } catch (e) {}

    return { activeDeviceId: '', devices: {} };
  }

  function writeStore(store) {
    try {
      global.localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
    } catch (e) {
      // Ignore quota/private-mode storage errors.
    }
  }

  function normalizeDevice(input, existing) {
    var base = existing || {};
    var deviceName = String(input.deviceName || base.deviceName || 'NexSocket_01');
    return {
      deviceId: String(input.deviceId || base.deviceId),
      bleDeviceId: String(input.bleDeviceId !== undefined ? input.bleDeviceId : base.bleDeviceId || ''),
      deviceName: deviceName,
      friendlyName: String(input.friendlyName || base.friendlyName || deviceName),
      lastIp: String(input.lastIp !== undefined ? input.lastIp : base.lastIp || ''),
      hostname: String(input.hostname !== undefined ? input.hostname : base.hostname || ''),
      lastConnectedAt: input.lastConnectedAt || base.lastConnectedAt || '',
      lastSyncedAt: input.lastSyncedAt || base.lastSyncedAt || '',
      firmwareVersion: input.firmwareVersion || base.firmwareVersion || 'Not available',
      history: Array.isArray(base.history) ? base.history : [],
    };
  }

  function getAll() {
    var store = readStore();
    return Object.keys(store.devices).map(function (id) {
      return store.devices[id];
    });
  }

  function getActive() {
    var store = readStore();
    if (store.activeDeviceId && store.devices[store.activeDeviceId]) {
      return store.devices[store.activeDeviceId];
    }
    var keys = Object.keys(store.devices);
    if (keys.length > 0) {
      return store.devices[keys[0]];
    }
    return null;
  }

  function setActive(deviceId) {
    var store = readStore();
    if (!deviceId || !store.devices[deviceId]) {
      return null;
    }
    store.activeDeviceId = deviceId;
    writeStore(store);
    return store.devices[deviceId];
  }

  function save(device) {
    if (!device || !device.deviceId) {
      return null;
    }
    var store = readStore();
    var existing = store.devices[device.deviceId];
    var record = normalizeDevice(device, existing);
    if (!device.lastConnectedAt && !record.lastConnectedAt) {
      record.lastConnectedAt = new Date().toISOString();
    }
    store.devices[record.deviceId] = record;
    store.activeDeviceId = record.deviceId;
    writeStore(store);
    return record;
  }

  function renameDevice(deviceId, friendlyName) {
    var clean = String(friendlyName || '').trim();
    if (!deviceId || !clean) {
      return null;
    }
    var store = readStore();
    if (!store.devices[deviceId]) {
      return null;
    }
    store.devices[deviceId].friendlyName = clean.slice(0, 32);
    writeStore(store);
    return store.devices[deviceId];
  }

  function appendHistory(deviceId, entry) {
    if (!deviceId || !entry || !entry.type) {
      return [];
    }
    var store = readStore();
    if (!store.devices[deviceId]) {
      return [];
    }
    var list = Array.isArray(store.devices[deviceId].history) ? store.devices[deviceId].history : [];
    var item = {
      type: String(entry.type),
      timestamp: entry.timestamp || new Date().toISOString(),
      deviceId: String(deviceId),
      outlet: entry.outlet || null,
      result: entry.result || 'Success',
    };
    list.unshift(item);
    if (list.length > MAX_HISTORY) {
      list = list.slice(0, MAX_HISTORY);
    }
    store.devices[deviceId].history = list;
    writeStore(store);
    return list;
  }

  function removeDevice(deviceId) {
    var store = readStore();
    if (!deviceId || !store.devices[deviceId]) {
      return getActive();
    }
    delete store.devices[deviceId];
    if (store.activeDeviceId === deviceId) {
      var remaining = Object.keys(store.devices);
      store.activeDeviceId = remaining.length > 0 ? remaining[0] : '';
    }
    writeStore(store);
    return getActive();
  }

  function clear() {
    var active = getActive();
    if (active) {
      removeDevice(active.deviceId);
    }
  }

  global.NexSocketStorage = {
    load: getActive,
    save: save,
    clear: clear,
    getAll: getAll,
    getActive: getActive,
    setActive: setActive,
    renameDevice: renameDevice,
    removeDevice: removeDevice,
    appendHistory: appendHistory,
  };
})(window);
