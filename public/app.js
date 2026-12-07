/**
 * NexSocket UI Controller
 * Manages Remembered Device identity, Local Network Access reconnection,
 * progressive BLE provisioning, and hardware-confirmed outlet controls.
 */
(function () {
  'use strict';

  var storage = window.NexSocketStorage;
  var api = window.NexSocketWifi;
  var ble = window.NexSocketBleProvisioning.CLIENT;

  var connectionStateEl = document.getElementById('connection-state');
  var connectionDetailEl = document.getElementById('connection-detail');
  var savedDeviceBox = document.getElementById('saved-device-box');
  var savedDeviceNameEl = document.getElementById('saved-device-name');
  var savedDeviceIdEl = document.getElementById('saved-device-id');
  var savedDeviceAddressEl = document.getElementById('saved-device-address');
  var wifiStatusTextEl = document.getElementById('wifi-status-text');
  var bleStatusTextEl = document.getElementById('ble-status-text');

  var unsavedBreakdown = document.getElementById('unsaved-breakdown');
  var unsavedBleTextEl = document.getElementById('unsaved-ble-text');
  var unsavedWifiTextEl = document.getElementById('unsaved-wifi-text');
  var deviceStatusTextEl = document.getElementById('device-status-text');

  var btnReconnectDevice = document.getElementById('btn-reconnect-device');
  var btnPairDevice = document.getElementById('btn-pair-device');
  var btnForgetDevice = document.getElementById('btn-forget-device');

  var wifiSetupForm = document.getElementById('wifi-setup-form');
  var wifiSsidInput = document.getElementById('wifi-ssid');
  var wifiPasswordInput = document.getElementById('wifi-password');
  var btnTogglePassword = document.getElementById('btn-toggle-password');
  var btnWifiSubmit = document.getElementById('btn-wifi-submit');
  var espLocalLink = document.getElementById('esp-local-link');

  var outlet1Card = document.getElementById('outlet-1-card');
  var outlet1Badge = document.getElementById('outlet-1-badge');
  var btnOutlet1 = document.getElementById('btn-outlet-1');

  var outlet2Card = document.getElementById('outlet-2-card');
  var outlet2Badge = document.getElementById('outlet-2-badge');
  var btnOutlet2 = document.getElementById('btn-outlet-2');

  var btnAllOn = document.getElementById('btn-all-on');
  var btnAllOff = document.getElementById('btn-all-off');
  var controlsHintEl = document.getElementById('controls-hint');
  var statusMessageEl = document.getElementById('status-message');

  var controlButtons = [btnOutlet1, btnOutlet2, btnAllOn, btnAllOff];

  var outletState = { outlet1: null, outlet2: null };
  var isBusy = false;
  var isDeviceOnline = false;
  var savedDevice = storage.load();

  function setConnectionBadge(stateText, detailText) {
    var displayBadge = stateText === 'Pairing Cancelled' ? (savedDevice ? 'Saved Device' : 'No Saved Device') : stateText;
    connectionStateEl.textContent = displayBadge;
    connectionStateEl.classList.toggle('is-online', displayBadge === 'Online');
    connectionStateEl.classList.toggle(
      'is-progress',
      displayBadge === 'Checking Device' ||
        displayBadge === 'Reconnecting' ||
        displayBadge === 'Searching for Device' ||
        displayBadge === 'Device Found' ||
        displayBadge === 'Bluetooth Connected' ||
        displayBadge === 'Wi-Fi Configuration' ||
        displayBadge === 'Connecting to Wi-Fi'
    );
    connectionStateEl.classList.toggle(
      'is-error',
      displayBadge === 'Connection Error' || displayBadge === 'Permission Required'
    );
    if (typeof detailText === 'string') {
      connectionDetailEl.textContent = detailText;
    }
  }

  function setStatusBreakdown(bleText, wifiText, deviceText) {
    if (bleText !== null) {
      bleStatusTextEl.textContent = bleText;
      unsavedBleTextEl.textContent = bleText;
    }
    if (wifiText !== null) {
      wifiStatusTextEl.textContent = wifiText;
      unsavedWifiTextEl.textContent = wifiText;
    }
    if (deviceText !== null) {
      deviceStatusTextEl.textContent = deviceText;
    }
  }

  function renderSavedDeviceSection() {
    if (!savedDevice) {
      savedDeviceBox.hidden = true;
      unsavedBreakdown.hidden = false;
      btnPairDevice.textContent = 'Pair Device';
      btnForgetDevice.hidden = true;
      btnReconnectDevice.hidden = true;
      return;
    }

    savedDeviceBox.hidden = false;
    unsavedBreakdown.hidden = true;
    savedDeviceNameEl.textContent = savedDevice.deviceName || 'NexSocket_01';
    savedDeviceIdEl.textContent = savedDevice.deviceId || '--';
    savedDeviceAddressEl.textContent = savedDevice.lastIp || savedDevice.hostname || '--';
    btnPairDevice.textContent = 'Pair New Device';
    btnForgetDevice.hidden = false;
  }

  function setStatusMessage(text, isError) {
    statusMessageEl.textContent = text;
    statusMessageEl.classList.toggle('is-error', Boolean(isError));
  }

  function setControlsDisabled(disabled) {
    for (var i = 0; i < controlButtons.length; i += 1) {
      controlButtons[i].disabled = disabled;
    }
    controlsHintEl.hidden = !disabled || isDeviceOnline;
  }

  function renderOutletCard(cardEl, badgeEl, btnEl, stateVal, pendingLabel) {
    var isUnknown = stateVal === null || typeof stateVal !== 'boolean';
    var isOn = stateVal === true;

    cardEl.classList.toggle('is-on', isOn);
    cardEl.classList.toggle('is-unknown', isUnknown);

    if (isUnknown) {
      badgeEl.textContent = 'UNKNOWN';
      btnEl.setAttribute('aria-pressed', 'false');
      btnEl.textContent = pendingLabel || 'Unavailable';
      return;
    }

    badgeEl.textContent = isOn ? 'ON' : 'OFF';
    btnEl.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    btnEl.textContent = pendingLabel || (isOn ? 'Turn Off' : 'Turn On');
  }

  function applyHardwareState(nextState) {
    outletState.outlet1 = nextState.outlet1;
    outletState.outlet2 = nextState.outlet2;
    renderOutletCard(outlet1Card, outlet1Badge, btnOutlet1, outletState.outlet1);
    renderOutletCard(outlet2Card, outlet2Badge, btnOutlet2, outletState.outlet2);
  }

  function setOfflineState() {
    isDeviceOnline = false;
    applyHardwareState({ outlet1: null, outlet2: null });
    setControlsDisabled(true);
  }

  function applyVerifiedOnlineDevice(data) {
    isDeviceOnline = true;
    if (data.deviceId) {
      savedDevice = storage.save({
        deviceId: data.deviceId,
        deviceName: data.deviceName || (savedDevice && savedDevice.deviceName) || 'NexSocket_01',
        lastIp: data.ip || (savedDevice && savedDevice.lastIp) || '',
        hostname: data.hostname || (savedDevice && savedDevice.hostname) || '',
      });
      renderSavedDeviceSection();
    }

    applyHardwareState({ outlet1: data.outlet1, outlet2: data.outlet2 });
    setControlsDisabled(false);
    btnReconnectDevice.hidden = true;
    wifiSetupForm.hidden = true;
    espLocalLink.hidden = true;
    setStatusBreakdown(ble.device && ble.device.gatt && ble.device.gatt.connected ? 'Connected' : 'Optional (Wi-Fi active)', 'Connected', 'Online');
    setConnectionBadge('Online', 'Your device is ready.');
    setStatusMessage('', false);
  }

  async function attemptReconnection(fromUserGesture) {
    if (!savedDevice && !api.hasTarget()) {
      return;
    }

    setConnectionBadge('Reconnecting', 'Contacting your ESP32 over local Wi-Fi...');
    setStatusBreakdown(null, 'Checking...', 'Offline');
    btnReconnectDevice.disabled = true;

    try {
      var data = savedDevice
        ? await api.probeAndVerify(savedDevice)
        : await api.getStatus();
      applyVerifiedOnlineDevice(data);
    } catch (err) {
      setOfflineState();
      btnReconnectDevice.hidden = false;
      var perm = await api.checkLocalNetworkPermission();

      if (perm === 'denied') {
        setStatusBreakdown(null, 'Blocked', 'Offline');
        setConnectionBadge(
          'Permission Required',
          'Local Network Access is denied. Allow Local Network Access in browser site settings, then tap Reconnect Device.'
        );
      } else if (window.location.protocol === 'https:' && savedDevice && savedDevice.lastIp && perm === 'unsupported') {
        setStatusBreakdown(null, 'HTTPS Blocked', 'Offline');
        setConnectionBadge(
          'Offline',
          'This browser does not allow HTTPS-to-LAN requests. Open the local ESP32 page or use Chrome.'
        );
        espLocalLink.href = 'http://' + savedDevice.lastIp + '/';
        espLocalLink.textContent = 'Open NexSocket (' + savedDevice.lastIp + ')';
        espLocalLink.hidden = false;
      } else {
        setStatusBreakdown(null, 'Unreachable', 'Offline');
        setConnectionBadge(
          'Offline',
          (err && err.message ? err.message + ' ' : '') +
            (fromUserGesture ? 'Ensure ESP32 and phone are on the same Wi-Fi.' : 'Tap Reconnect Device to try again.')
        );
      }
    } finally {
      btnReconnectDevice.disabled = false;
    }
  }

  async function initializeOnLoad() {
    renderSavedDeviceSection();

    if (api.hasTarget() && !savedDevice) {
      setConnectionBadge('Checking Device', 'Checking ESP32 at ' + api.getBaseUrl() + '...');
      await attemptReconnection(false);
      return;
    }

    if (!savedDevice) {
      var compat = ble.checkCompatibility();
      setStatusBreakdown(compat.supported ? 'Not Connected' : 'Unsupported', 'Not Configured', 'Offline');
      setConnectionBadge(
        'No Saved Device',
        compat.supported ? 'Pair your ESP32 to get started.' : compat.reason
      );
      setOfflineState();
      return;
    }

    setConnectionBadge('Checking Device', 'Checking Local Network Access permission...');
    var permission = await api.checkLocalNetworkPermission();

    if (permission === 'granted' || permission === 'not-required') {
      await attemptReconnection(false);
      return;
    }

    if (permission === 'prompt') {
      setOfflineState();
      btnReconnectDevice.hidden = false;
      setStatusBreakdown('Not Connected', 'Permission Needed', 'Offline');
      setConnectionBadge(
        'Permission Required',
        'Local Network Access permission is needed to reach your saved ESP32. Tap Reconnect Device to allow.'
      );
      return;
    }

    if (permission === 'denied') {
      setOfflineState();
      btnReconnectDevice.hidden = false;
      setStatusBreakdown('Not Connected', 'Blocked', 'Offline');
      setConnectionBadge(
        'Permission Required',
        'Local Network Access was denied. Enable it in browser site settings, then tap Reconnect Device.'
      );
      return;
    }

    // Fallback when Permissions API does not expose 'local-network'
    setOfflineState();
    btnReconnectDevice.hidden = false;
    setStatusBreakdown('Not Connected', 'Saved', 'Offline');
    setConnectionBadge('Saved Device', 'Tap Reconnect Device to connect to your saved ESP32.');
  }

  function handleWifiProvisioningStatus(status) {
    if (!status || !status.state) {
      return;
    }

    if (status.state === 'connected' && status.ip) {
      wifiSetupForm.hidden = true;
      savedDevice = storage.save({
        deviceId: status.deviceId || (savedDevice && savedDevice.deviceId) || 'NXS-01',
        deviceName: status.deviceName || 'NexSocket_01',
        lastIp: status.ip,
        hostname: status.hostname || '',
      });
      renderSavedDeviceSection();

      api.setBaseUrl('http://' + status.ip);
      attemptReconnection(true);
      return;
    }

    if (status.state === 'connecting') {
      setStatusBreakdown('Connected', 'Connecting...', 'Offline');
      setConnectionBadge('Connecting to Wi-Fi', 'ESP32 is joining your Wi-Fi network...');
      return;
    }

    if (status.state === 'failed') {
      wifiSetupForm.hidden = false;
      btnWifiSubmit.disabled = false;
      btnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
      setStatusBreakdown('Connected', 'Failed', 'Offline');
      setConnectionBadge(
        'Connection Error',
        status.error || 'ESP32 could not join Wi-Fi. Check SSID and password.'
      );
      return;
    }

    wifiSetupForm.hidden = false;
    btnWifiSubmit.disabled = false;
    btnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
    setStatusBreakdown('Connected', 'Not Configured', 'Offline');
    setConnectionBadge('Wi-Fi Configuration', 'Enter Wi-Fi credentials for your ESP32.');
  }

  ble.onStateChange = function (state, detail) {
    if (state === 'Not Connected' && isDeviceOnline) {
      setStatusBreakdown('Closed (Wi-Fi active)', 'Connected', 'Online');
      return;
    }

    setConnectionBadge(state, detail);
    if (state === 'Searching for Device') {
      setStatusBreakdown('Searching...', null, null);
    } else if (state === 'Device Found') {
      setStatusBreakdown('Found', null, null);
    } else if (state === 'Bluetooth Connected') {
      setStatusBreakdown('Connected', null, null);
    } else if (state === 'Pairing Cancelled') {
      setStatusBreakdown('Not Connected', null, isDeviceOnline ? 'Online' : 'Offline');
    } else if (state === 'Connection Error') {
      setStatusBreakdown('Error', null, isDeviceOnline ? 'Online' : 'Offline');
    } else if (state === 'Not Connected') {
      setStatusBreakdown('Not Connected', null, isDeviceOnline ? 'Online' : 'Offline');
    }
  };

  ble.onWifiStatus = function (status) {
    handleWifiProvisioningStatus(status);
  };

  btnReconnectDevice.addEventListener('click', function () {
    attemptReconnection(true);
  });

  btnPairDevice.addEventListener('click', async function () {
    btnPairDevice.disabled = true;
    espLocalLink.hidden = true;
    try {
      var initialStatus = await ble.pair();
      handleWifiProvisioningStatus(initialStatus);
    } catch (err) {
      // Reported via ble.onStateChange.
    } finally {
      btnPairDevice.disabled = false;
    }
  });

  btnForgetDevice.addEventListener('click', function () {
    storage.clear();
    savedDevice = null;
    api.setBaseUrl('');
    wifiSetupForm.hidden = true;
    espLocalLink.hidden = true;
    setOfflineState();
    renderSavedDeviceSection();
    setStatusBreakdown('Not Connected', 'Not Configured', 'Offline');
    setConnectionBadge('No Saved Device', 'Saved device cleared. Pair your ESP32 to connect.');
    setStatusMessage('', false);
  });

  btnTogglePassword.addEventListener('click', function () {
    var showing = wifiPasswordInput.type === 'text';
    wifiPasswordInput.type = showing ? 'password' : 'text';
    btnTogglePassword.textContent = showing ? 'Show' : 'Hide';
    btnTogglePassword.setAttribute('aria-pressed', showing ? 'false' : 'true');
  });

  wifiSetupForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    var ssid = wifiSsidInput.value.trim();
    var password = wifiPasswordInput.value;
    if (!ssid) {
      return;
    }

    btnWifiSubmit.disabled = true;
    btnWifiSubmit.textContent = 'Saving...';
    setStatusBreakdown('Connected', 'Connecting...', 'Offline');
    setConnectionBadge('Connecting to Wi-Fi', 'Sending Wi-Fi credentials to ESP32...');
    try {
      await ble.sendWifiCredentials(ssid, password);
    } catch (err) {
      btnWifiSubmit.disabled = false;
      btnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
      setStatusBreakdown('Connected', 'Failed', 'Offline');
      setConnectionBadge(
        'Connection Error',
        err && err.message ? err.message : 'Failed to send Wi-Fi credentials.'
      );
    }
  });

  async function executeAction(actionFn, activeButton) {
    if (isBusy || !isDeviceOnline) {
      return;
    }

    isBusy = true;
    setControlsDisabled(true);
    if (activeButton === btnOutlet1) {
      renderOutletCard(outlet1Card, outlet1Badge, btnOutlet1, outletState.outlet1, 'Updating...');
    } else if (activeButton === btnOutlet2) {
      renderOutletCard(outlet2Card, outlet2Badge, btnOutlet2, outletState.outlet2, 'Updating...');
    }

    try {
      var hardwareState = await actionFn();
      applyHardwareState({ outlet1: hardwareState.outlet1, outlet2: hardwareState.outlet2 });
      setStatusMessage('', false);
    } catch (err) {
      applyHardwareState(outletState);
      var message = err && err.message ? err.message : 'Command failed.';
      setStatusMessage('Command failed: ' + message, true);
    } finally {
      isBusy = false;
      setControlsDisabled(!isDeviceOnline);
    }
  }

  btnOutlet1.addEventListener('click', function () {
    if (outletState.outlet1 === null) return;
    executeAction(function () {
      return api.setOutlet1(!outletState.outlet1);
    }, btnOutlet1);
  });

  btnOutlet2.addEventListener('click', function () {
    if (outletState.outlet2 === null) return;
    executeAction(function () {
      return api.setOutlet2(!outletState.outlet2);
    }, btnOutlet2);
  });

  btnAllOn.addEventListener('click', function () {
    executeAction(function () {
      return api.setAll(true);
    }, btnAllOn);
  });

  btnAllOff.addEventListener('click', function () {
    executeAction(function () {
      return api.setAll(false);
    }, btnAllOff);
  });

  applyHardwareState(outletState);
  initializeOnLoad();
})();
