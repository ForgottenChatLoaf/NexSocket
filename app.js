/**
 * NexSocket UI Controller
 * Manages progressive BLE provisioning, Wi-Fi outlet controls, and hardware state sync.
 */
(function () {
  'use strict';

  var api = window.NexSocketWifi;
  var ble = window.NexSocketBleProvisioning.CLIENT;

  var connectionStateEl = document.getElementById('connection-state');
  var connectionDetailEl = document.getElementById('connection-detail');
  var bleStatusTextEl = document.getElementById('ble-status-text');
  var wifiStatusTextEl = document.getElementById('wifi-status-text');
  var deviceStatusTextEl = document.getElementById('device-status-text');

  var btnPairDevice = document.getElementById('btn-pair-device');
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
  var statusMessageEl = document.getElementById('status-message');

  var controlButtons = [btnOutlet1, btnOutlet2, btnAllOn, btnAllOff];

  var outletState = {
    outlet1: false,
    outlet2: false,
  };
  var isBusy = false;
  var isDeviceOnline = false;

  function setConnectionBadge(stateText, detailText) {
    connectionStateEl.textContent = stateText;
    connectionStateEl.classList.toggle('is-online', stateText === 'Device Online');
    connectionStateEl.classList.toggle(
      'is-progress',
      stateText === 'Searching for Device' ||
        stateText === 'Device Found' ||
        stateText === 'Bluetooth Connected' ||
        stateText === 'Wi-Fi Configuration' ||
        stateText === 'Connecting to Wi-Fi'
    );
    connectionStateEl.classList.toggle('is-error', stateText === 'Connection Error');
    if (typeof detailText === 'string') {
      connectionDetailEl.textContent = detailText;
    }
  }

  function setBreakdown(bleText, wifiText, deviceText) {
    if (bleText !== null) bleStatusTextEl.textContent = bleText;
    if (wifiText !== null) wifiStatusTextEl.textContent = wifiText;
    if (deviceText !== null) deviceStatusTextEl.textContent = deviceText;
  }

  function setStatusMessage(text, isError) {
    statusMessageEl.textContent = text;
    statusMessageEl.classList.toggle('is-error', Boolean(isError));
  }

  function setControlsDisabled(disabled) {
    for (var i = 0; i < controlButtons.length; i += 1) {
      controlButtons[i].disabled = disabled;
    }
  }

  function renderOutletCard(cardEl, badgeEl, btnEl, isOn, pendingLabel) {
    cardEl.classList.toggle('is-on', isOn);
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

  function handleWifiProvisioningStatus(status) {
    if (!status || !status.state) {
      return;
    }

    if (status.state === 'connected' && status.ip) {
      wifiSetupForm.hidden = true;
      btnPairDevice.hidden = true;
      var espUrl = 'http://' + status.ip;
      setBreakdown(null, 'Connected (' + status.ip + ')', 'Online');

      if (window.location.protocol === 'https:') {
        setConnectionBadge('Device Online', 'Wi-Fi confirmed. Open the local link below to control outlets.');
        espLocalLink.href = espUrl + '/';
        espLocalLink.textContent = 'Open NexSocket (' + status.ip + ')';
        espLocalLink.hidden = false;
        isDeviceOnline = false;
        setControlsDisabled(true);
      } else {
        espLocalLink.hidden = true;
        api.setBaseUrl(espUrl);
        syncStatus();
      }
      return;
    }

    if (status.state === 'connecting') {
      setBreakdown('Connected', 'Connecting...', 'Offline');
      setConnectionBadge('Connecting to Wi-Fi', 'ESP32 is joining your Wi-Fi network...');
      return;
    }

    if (status.state === 'failed') {
      wifiSetupForm.hidden = false;
      btnWifiSubmit.disabled = false;
      btnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
      setBreakdown('Connected', 'Failed', 'Offline');
      setConnectionBadge(
        'Connection Error',
        status.error || 'ESP32 could not join Wi-Fi. Check SSID and password.'
      );
      return;
    }

    // unconfigured
    wifiSetupForm.hidden = false;
    btnWifiSubmit.disabled = false;
    btnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
    setBreakdown('Connected', 'Not Configured', 'Offline');
    setConnectionBadge('Wi-Fi Configuration', 'Enter Wi-Fi credentials for your ESP32.');
  }

  ble.onStateChange = function (state, detail) {
    setConnectionBadge(state, detail);
    if (state === 'Searching for Device') {
      setBreakdown('Searching...', null, null);
    } else if (state === 'Device Found') {
      setBreakdown('Found', null, null);
    } else if (state === 'Bluetooth Connected') {
      setBreakdown('Connected', null, null);
    } else if (state === 'Connection Error') {
      setBreakdown('Error', null, isDeviceOnline ? 'Online' : 'Offline');
    } else if (state === 'Not Connected') {
      setBreakdown('Not Connected', null, isDeviceOnline ? 'Online' : 'Offline');
    }
  };

  ble.onWifiStatus = function (status) {
    handleWifiProvisioningStatus(status);
  };

  btnPairDevice.addEventListener('click', async function () {
    btnPairDevice.disabled = true;
    espLocalLink.hidden = true;
    try {
      var initialStatus = await ble.pair();
      handleWifiProvisioningStatus(initialStatus);
    } catch (err) {
      // State and detail are reported via ble.onStateChange.
    } finally {
      btnPairDevice.disabled = false;
    }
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
    setBreakdown('Connected', 'Connecting...', 'Offline');
    setConnectionBadge('Connecting to Wi-Fi', 'Sending Wi-Fi credentials to ESP32...');
    try {
      await ble.sendWifiCredentials(ssid, password);
    } catch (err) {
      btnWifiSubmit.disabled = false;
      btnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
      setBreakdown('Connected', 'Failed', 'Offline');
      setConnectionBadge(
        'Connection Error',
        err && err.message ? err.message : 'Failed to send Wi-Fi credentials.'
      );
    }
  });

  async function syncStatus() {
    if (!api.hasTarget()) {
      isDeviceOnline = false;
      setControlsDisabled(true);
      return;
    }

    try {
      var hardwareState = await api.getStatus();
      isDeviceOnline = true;
      applyHardwareState(hardwareState);
      setControlsDisabled(false);
      btnPairDevice.hidden = true;
      wifiSetupForm.hidden = true;
      setBreakdown('Optional (Wi-Fi active)', 'Connected', 'Online');
      setConnectionBadge('Device Online', 'Connected over local Wi-Fi (' + api.getBaseUrl() + ')');
      setStatusMessage('', false);
    } catch (err) {
      isDeviceOnline = false;
      setControlsDisabled(true);
      setBreakdown(null, 'Unreachable', 'Offline');
      setConnectionBadge('Connection Error', 'Cannot reach ESP32 at ' + api.getBaseUrl());
      setStatusMessage('Device offline. Check Wi-Fi connection.', true);
    }
  }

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
      applyHardwareState(hardwareState);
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
    executeAction(function () {
      return api.setOutlet1(!outletState.outlet1);
    }, btnOutlet1);
  });

  btnOutlet2.addEventListener('click', function () {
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

  if (api.hasTarget()) {
    syncStatus();
  } else {
    var compat = ble.checkCompatibility();
    setBreakdown(compat.supported ? 'Not Connected' : 'Unsupported', 'Not Configured', 'Offline');
    setConnectionBadge(
      'Not Connected',
      compat.supported ? 'Connect your ESP32 to NexSocket' : compat.reason
    );
    setControlsDisabled(true);
  }
})();
