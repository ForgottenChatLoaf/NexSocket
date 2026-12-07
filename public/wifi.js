/**
 * NexSocket Wi-Fi HTTP Client
 * Handles Local Network Access permissions, device verification, and outlet commands.
 */
(function (global) {
  'use strict';

  var REQUEST_TIMEOUT_MS = 4500;

  function resolveInitialBaseUrl() {
    var params = new URLSearchParams(window.location.search);
    var espParam = params.get('esp');
    if (espParam) {
      return espParam.replace(/\/+$/, '');
    }

    // Same-origin when served directly by the ESP32 WebServer.
    if (
      window.location.protocol !== 'file:' &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1' &&
      !window.location.hostname.endsWith('.vercel.app') &&
      window.location.protocol === 'http:'
    ) {
      return '';
    }

    return '';
  }

  var baseUrl = resolveInitialBaseUrl();

  async function checkLocalNetworkPermission() {
    if (window.location.protocol !== 'https:') {
      return 'not-required';
    }
    if (typeof navigator === 'undefined' || !navigator.permissions || !navigator.permissions.query) {
      return 'unsupported';
    }
    try {
      var status = await navigator.permissions.query({ name: 'local-network' });
      return status.state; // 'granted' | 'prompt' | 'denied'
    } catch (e) {
      return 'unsupported';
    }
  }

  async function fetchWithTarget(targetBase, method, path) {
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var timer = controller
      ? setTimeout(function () {
          controller.abort();
        }, REQUEST_TIMEOUT_MS)
      : null;

    var options = {
      method: method,
      headers: { Accept: 'application/json' },
    };

    if (controller) {
      options.signal = controller.signal;
    }

    if (window.location.protocol === 'https:' && targetBase.indexOf('http://') === 0) {
      options.targetAddressSpace = 'local';
    }

    try {
      var response = await fetch(targetBase + path, options);
      if (!response.ok) {
        throw new Error('ESP32 returned HTTP ' + response.status);
      }
      var data = await response.json();
      if (typeof data.outlet1 !== 'boolean' || typeof data.outlet2 !== 'boolean') {
        throw new Error('Invalid status payload from ESP32.');
      }
      return data;
    } finally {
      if (timer) {
        clearTimeout(timer);
      }
    }
  }

  async function requestJson(method, path) {
    if (!hasTarget()) {
      throw new Error('No ESP32 Wi-Fi target configured.');
    }
    return fetchWithTarget(baseUrl, method, path);
  }

  function hasTarget() {
    return Boolean(
      baseUrl ||
        (window.location.protocol === 'http:' &&
          window.location.hostname !== 'localhost' &&
          window.location.hostname !== '127.0.0.1')
    );
  }

  /**
   * Attempt to reach a remembered ESP32 via last known IP, falling back to mDNS hostname.
   * Verifies deviceId when available to ensure we connected to the right ESP32.
   */
  async function probeAndVerify(savedDevice) {
    var candidates = [];
    if (savedDevice && savedDevice.lastIp) {
      candidates.push('http://' + savedDevice.lastIp);
    }
    if (savedDevice && savedDevice.hostname) {
      var mdnsUrl = 'http://' + savedDevice.hostname;
      if (candidates.indexOf(mdnsUrl) === -1) {
        candidates.push(mdnsUrl);
      }
    }

    if (candidates.length === 0) {
      throw new Error('No saved address for this device.');
    }

    var lastErr = null;
    for (var i = 0; i < candidates.length; i += 1) {
      try {
        var data = await fetchWithTarget(candidates[i], 'GET', '/api/status');
        if (savedDevice.deviceId && data.deviceId && data.deviceId !== savedDevice.deviceId) {
          throw new Error('Device ID mismatch at ' + candidates[i] + '.');
        }
        baseUrl = data.ip ? 'http://' + data.ip : candidates[i];
        return data;
      } catch (err) {
        lastErr = err;
      }
    }

    throw lastErr || new Error('Saved ESP32 could not be reached.');
  }

  global.NexSocketWifi = {
    setBaseUrl: function (url) {
      baseUrl = (url || '').replace(/\/+$/, '');
    },
    getBaseUrl: function () {
      return baseUrl || window.location.origin;
    },
    hasTarget: hasTarget,
    checkLocalNetworkPermission: checkLocalNetworkPermission,
    probeAndVerify: probeAndVerify,
    getStatus: function () {
      return requestJson('GET', '/api/status');
    },
    setOutlet1: function (turnOn) {
      return requestJson('POST', turnOn ? '/api/outlet/1/on' : '/api/outlet/1/off');
    },
    setOutlet2: function (turnOn) {
      return requestJson('POST', turnOn ? '/api/outlet/2/on' : '/api/outlet/2/off');
    },
    setAll: function (turnOn) {
      return requestJson('POST', turnOn ? '/api/all/on' : '/api/all/off');
    },
  };
})(window);
