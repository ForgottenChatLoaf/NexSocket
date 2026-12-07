/**
 * NexSocket Wi-Fi HTTP Client
 * Communicates with the ESP32 over local Wi-Fi and reads actual LED GPIO states.
 */
(function (global) {
  'use strict';

  function resolveInitialBaseUrl() {
    var params = new URLSearchParams(window.location.search);
    var espParam = params.get('esp');
    if (espParam) {
      return espParam.replace(/\/+$/, '');
    }

    // When served directly by the ESP32 WebServer, use same-origin relative paths.
    if (
      window.location.protocol !== 'file:' &&
      window.location.hostname !== 'localhost' &&
      window.location.hostname !== '127.0.0.1'
    ) {
      return '';
    }

    return '';
  }

  var baseUrl = resolveInitialBaseUrl();

  async function requestJson(method, path) {
    if (!baseUrl && (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1' || window.location.protocol === 'file:')) {
      throw new Error('ESP32 Wi-Fi IP not set yet. Pair Device first or pass ?esp=http://<ESP32_IP>.');
    }

    var response = await fetch(baseUrl + path, {
      method: method,
      headers: {
        Accept: 'application/json',
      },
    });

    if (!response.ok) {
      throw new Error('ESP32 returned HTTP ' + response.status);
    }

    var data = await response.json();
    if (typeof data.outlet1 !== 'boolean' || typeof data.outlet2 !== 'boolean') {
      throw new Error('Invalid status payload from ESP32.');
    }

    return {
      outlet1: data.outlet1,
      outlet2: data.outlet2,
    };
  }

  global.NexSocketWifi = {
    setBaseUrl: function (url) {
      baseUrl = (url || '').replace(/\/+$/, '');
    },
    getBaseUrl: function () {
      return baseUrl || window.location.origin;
    },
    hasTarget: function () {
      return Boolean(
        baseUrl ||
        (window.location.protocol !== 'file:' &&
          window.location.hostname !== 'localhost' &&
          window.location.hostname !== '127.0.0.1')
      );
    },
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
