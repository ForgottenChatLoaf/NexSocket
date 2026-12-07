/**
 * NexSocket UI Controller (BLE-First Architecture)
 * Primary transport: Phone browser -> BLE -> ESP32 -> GPIO outputs.
 * Wi-Fi remains an optional addon and never blocks outlet controls.
 */
(function () {
  'use strict';

  var storage = window.NexSocketStorage;
  var ble = window.NexSocketBleProvisioning.CLIENT;

  var connectionStateEl = document.getElementById('connection-state');
  var connectionDetailEl = document.getElementById('connection-detail');
  var savedDeviceBox = document.getElementById('saved-device-box');
  var savedDeviceNameEl = document.getElementById('saved-device-name');
  var savedDeviceStatusEl = document.getElementById('saved-device-status');
  var savedDeviceIdEl = document.getElementById('saved-device-id');
  var wifiStatusTextEl = document.getElementById('wifi-status-text');
  var bleStatusTextEl = document.getElementById('ble-status-text');

  var unsavedBreakdown = document.getElementById('unsaved-breakdown');
  var unsavedBleTextEl = document.getElementById('unsaved-ble-text');
  var unsavedWifiTextEl = document.getElementById('unsaved-wifi-text');
  var deviceStatusTextEl = document.getElementById('device-status-text');

  var btnReconnectDevice = document.getElementById('btn-reconnect-device');
  var btnPairDevice = document.getElementById('btn-pair-device');
  var btnOptionalWifi = document.getElementById('btn-optional-wifi');
  var btnForgetDevice = document.getElementById('btn-forget-device');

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

  // 3-Step Pairing Modal Elements
  var pairingModal = document.getElementById('pairing-modal');
  var pairingStepCounter = document.getElementById('pairing-step-counter');
  var btnClosePairing = document.getElementById('btn-close-pairing');
  var stepper1 = document.getElementById('stepper-1');
  var stepper2 = document.getElementById('stepper-2');
  var stepper3 = document.getElementById('stepper-3');

  var pairingStep1 = document.getElementById('pairing-step-1');
  var btnSearchDevices = document.getElementById('btn-search-devices');
  var pairingStep1Feedback = document.getElementById('pairing-step1-feedback');
  var pairingTroubleshoot = document.getElementById('pairing-troubleshoot');

  var pairingStep2 = document.getElementById('pairing-step-2');
  var pairingDeviceName = document.getElementById('pairing-device-name');
  var step2SelectedStatus = document.getElementById('step2-selected-status');
  var step2GattStatus = document.getElementById('step2-gatt-status');
  var step2ControlStatus = document.getElementById('step2-control-status');
  var pairingStep2Error = document.getElementById('pairing-step2-error');
  var btnRetryPairing = document.getElementById('btn-retry-pairing');

  var pairingStep3 = document.getElementById('pairing-step-3');
  var modalWifiForm = document.getElementById('modal-wifi-form');
  var modalWifiSsid = document.getElementById('modal-wifi-ssid');
  var modalWifiPassword = document.getElementById('modal-wifi-password');
  var modalBtnTogglePassword = document.getElementById('modal-btn-toggle-password');
  var modalBtnWifiSubmit = document.getElementById('modal-btn-wifi-submit');
  var pairingStep3Feedback = document.getElementById('pairing-step3-feedback');
  var modalWifiReady = document.getElementById('modal-wifi-ready');
  var modalAssignedIp = document.getElementById('modal-assigned-ip');
  var btnPairingDone = document.getElementById('btn-pairing-done');

  var controlButtons = [btnOutlet1, btnOutlet2, btnAllOn, btnAllOff];
  var outletState = { outlet1: null, outlet2: null };
  var isBusy = false;
  var isDeviceOnline = false;
  var savedDevice = storage.load();
  var currentModalStep = 1;

  function setConnectionBadge(stateText, detailText) {
    var displayBadge =
      stateText === 'Pairing Cancelled' ? (savedDevice ? 'Saved Device' : 'No Saved Device') : stateText;
    connectionStateEl.textContent = displayBadge;
    connectionStateEl.classList.toggle('is-online', displayBadge === 'Online');
    connectionStateEl.classList.toggle(
      'is-progress',
      displayBadge === 'Checking Device' ||
        displayBadge === 'Reconnecting' ||
        displayBadge === 'Searching for Device' ||
        displayBadge === 'Device Found'
    );
    connectionStateEl.classList.toggle('is-error', displayBadge === 'Connection Error');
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
      savedDeviceStatusEl.textContent = deviceText;
    }
  }

  function renderSavedDeviceSection() {
    if (!savedDevice) {
      savedDeviceBox.hidden = true;
      unsavedBreakdown.hidden = false;
      btnPairDevice.textContent = 'Pair Device';
      btnForgetDevice.hidden = true;
      btnReconnectDevice.hidden = true;
      btnOptionalWifi.hidden = true;
      return;
    }

    savedDeviceBox.hidden = false;
    unsavedBreakdown.hidden = true;
    savedDeviceNameEl.textContent = savedDevice.deviceName || 'NexSocket_01';
    savedDeviceIdEl.textContent = savedDevice.deviceId || '--';
    btnPairDevice.textContent = 'Pair New Device';
    btnForgetDevice.hidden = false;
    btnReconnectDevice.hidden = isDeviceOnline;
    btnOptionalWifi.hidden = !isDeviceOnline || !ble.wifiConfigChar;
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
    renderSavedDeviceSection();
  }

  // -------------------------------------------------------------------------
  // 3-Step Pairing Modal Helpers
  // -------------------------------------------------------------------------
  function setPill(el, text) {
    el.textContent = text;
    el.classList.toggle('is-done', text === 'Done');
    el.classList.toggle('is-active', text === 'Connecting' || text === 'Checking');
    el.classList.toggle('is-error', text === 'Failed');
  }

  function showModalStep(stepNum) {
    currentModalStep = stepNum;
    pairingStepCounter.textContent = 'Device Setup · Step ' + stepNum + ' of 3';
    pairingStep1.hidden = stepNum !== 1;
    pairingStep2.hidden = stepNum !== 2;
    pairingStep3.hidden = stepNum !== 3;

    stepper1.classList.toggle('is-active', stepNum === 1);
    stepper1.classList.toggle('is-done', stepNum > 1);

    stepper2.classList.toggle('is-active', stepNum === 2);
    stepper2.classList.toggle('is-done', stepNum > 2);

    stepper3.classList.toggle('is-active', stepNum === 3);
  }

  function openPairingModal(initialStep) {
    pairingStep1Feedback.hidden = true;
    pairingStep1Feedback.classList.remove('is-error');
    pairingTroubleshoot.hidden = true;
    pairingStep2Error.hidden = true;
    btnRetryPairing.hidden = true;
    pairingStep3Feedback.hidden = true;
    pairingStep3Feedback.classList.remove('is-error');
    modalWifiReady.hidden = true;
    modalWifiForm.hidden = false;
    modalBtnWifiSubmit.disabled = false;
    modalBtnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';

    var compat = ble.checkCompatibility();
    if (!compat.supported) {
      pairingStep1Feedback.textContent = compat.reason;
      pairingStep1Feedback.classList.add('is-error');
      pairingStep1Feedback.hidden = false;
      btnSearchDevices.disabled = true;
    } else {
      btnSearchDevices.disabled = false;
    }

    showModalStep(initialStep || 1);
    pairingModal.hidden = false;
  }

  function closePairingModal() {
    pairingModal.hidden = true;
  }

  function applyBleConnected(result) {
    var outletData = result.outletState;
    isDeviceOnline = true;

    savedDevice = storage.save({
      deviceId: outletData.deviceId || (savedDevice && savedDevice.deviceId) || 'NXS-01',
      bleDeviceId: result.bleDeviceId || (savedDevice && savedDevice.bleDeviceId) || '',
      deviceName: result.deviceName || 'NexSocket_01',
      lastIp: (result.wifiStatus && result.wifiStatus.ip) || (savedDevice && savedDevice.lastIp) || '',
      hostname: (result.wifiStatus && result.wifiStatus.hostname) || (savedDevice && savedDevice.hostname) || '',
    });

    applyHardwareState({ outlet1: outletData.outlet1, outlet2: outletData.outlet2 });
    setControlsDisabled(false);
    setStatusBreakdown('Connected', null, 'Online');
    setConnectionBadge('Online', 'Bluetooth control is ready.');
    setStatusMessage('', false);
    renderSavedDeviceSection();
  }

  async function initializeOnLoad() {
    renderSavedDeviceSection();

    if (!savedDevice) {
      var compat = ble.checkCompatibility();
      setStatusBreakdown(compat.supported ? 'Not Connected' : 'Unsupported', 'Not Configured', 'Offline');
      setConnectionBadge(
        'No Saved Device',
        compat.supported ? 'Pair your ESP32 via Bluetooth to get started.' : compat.reason
      );
      setOfflineState();
      return;
    }

    setConnectionBadge('Checking Device', 'Checking for saved Bluetooth device...');
    try {
      var reconnected = await ble.tryAutoReconnect(savedDevice);
      if (reconnected) {
        applyBleConnected(reconnected);
        return;
      }
    } catch (err) {
      // Fall back cleanly to Saved Device / Reconnect state.
    }

    setOfflineState();
    btnReconnectDevice.hidden = false;
    setStatusBreakdown('Not Connected', 'Optional', 'Offline');
    setConnectionBadge('Saved Device', 'Tap Reconnect Device to connect over Bluetooth.');
  }

  function handleOptionalWifiStatus(status) {
    if (!status || !status.state) {
      return;
    }

    if (status.state === 'connected' && status.ip) {
      setStatusBreakdown(null, 'Connected (' + status.ip + ')', null);
      if (savedDevice) {
        savedDevice = storage.save({
          deviceId: status.deviceId || savedDevice.deviceId,
          deviceName: status.deviceName || savedDevice.deviceName,
          lastIp: status.ip,
          hostname: status.hostname || savedDevice.hostname,
        });
      }
      if (!pairingModal.hidden && currentModalStep === 3) {
        modalWifiForm.hidden = true;
        pairingStep3Feedback.hidden = true;
        modalAssignedIp.textContent = status.ip;
        modalWifiReady.hidden = false;
      }
      return;
    }

    if (status.state === 'connecting') {
      setStatusBreakdown(null, 'Connecting...', null);
      if (!pairingModal.hidden && currentModalStep === 3) {
        pairingStep3Feedback.textContent = 'ESP32 is connecting to Wi-Fi...';
        pairingStep3Feedback.classList.remove('is-error');
        pairingStep3Feedback.hidden = false;
      }
      return;
    }

    if (status.state === 'failed') {
      var errText = status.error || 'ESP32 could not join Wi-Fi. Bluetooth control remains active.';
      setStatusBreakdown(null, 'Failed', null);
      if (!pairingModal.hidden && currentModalStep === 3) {
        modalWifiForm.hidden = false;
        modalBtnWifiSubmit.disabled = false;
        modalBtnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
        pairingStep3Feedback.textContent = errText;
        pairingStep3Feedback.classList.add('is-error');
        pairingStep3Feedback.hidden = false;
      }
      return;
    }

    setStatusBreakdown(null, 'Not Configured', null);
  }

  ble.onStepProgress = function (stepData) {
    pairingDeviceName.textContent = stepData.deviceName || 'NexSocket_01';
    setPill(step2SelectedStatus, stepData.selected);
    setPill(step2GattStatus, stepData.gatt);
    setPill(step2ControlStatus, stepData.controlCheck);
  };

  ble.onOutletState = function (nextState) {
    if (!ble.isConnected()) {
      return;
    }
    applyHardwareState({ outlet1: nextState.outlet1, outlet2: nextState.outlet2 });
  };

  ble.onWifiStatus = function (status) {
    handleOptionalWifiStatus(status);
  };

  ble.onStateChange = function (state, detail, code) {
    setConnectionBadge(state, detail);

    if (state === 'Searching for Device') {
      setStatusBreakdown('Searching...', null, null);
    } else if (state === 'Device Found') {
      setStatusBreakdown('Found', null, null);
      if (!pairingModal.hidden) {
        showModalStep(2);
      }
    } else if (state === 'Online') {
      setStatusBreakdown('Connected', null, 'Online');
    } else if (state === 'Pairing Cancelled') {
      setStatusBreakdown('Not Connected', null, isDeviceOnline ? 'Online' : 'Offline');
      if (!pairingModal.hidden) {
        showModalStep(1);
        pairingStep1Feedback.textContent =
          'Pairing cancelled. No device was selected. If your ESP32 did not appear, review the checks below.';
        pairingStep1Feedback.classList.remove('is-error');
        pairingStep1Feedback.hidden = false;
        pairingTroubleshoot.hidden = false;
      }
    } else if (state === 'Connection Error') {
      setStatusBreakdown('Error', null, isDeviceOnline ? 'Online' : 'Offline');
      if (!pairingModal.hidden) {
        if (currentModalStep === 1 || code === 'BLUETOOTH_UNAVAILABLE' || code === 'DISCOVERY_FAILED') {
          showModalStep(1);
          pairingStep1Feedback.textContent = detail;
          pairingStep1Feedback.classList.add('is-error');
          pairingStep1Feedback.hidden = false;
          pairingTroubleshoot.hidden = false;
        } else if (currentModalStep === 2) {
          pairingStep2Error.textContent = detail;
          pairingStep2Error.hidden = false;
          btnRetryPairing.hidden = false;
        }
      }
    } else if (state === 'Offline' || state === 'Not Connected') {
      setOfflineState();
      setStatusBreakdown('Not Connected', null, 'Offline');
      if (!pairingModal.hidden && currentModalStep >= 2 && code === 'DISCONNECTED') {
        pairingStep2Error.textContent = 'Bluetooth device disconnected unexpectedly.';
        pairingStep2Error.hidden = false;
        btnRetryPairing.hidden = false;
      }
    }
  };

  btnPairDevice.addEventListener('click', function () {
    openPairingModal(1);
  });

  btnReconnectDevice.addEventListener('click', function () {
    openPairingModal(1);
  });

  btnOptionalWifi.addEventListener('click', function () {
    openPairingModal(3);
  });

  btnClosePairing.addEventListener('click', closePairingModal);
  btnPairingDone.addEventListener('click', closePairingModal);

  btnRetryPairing.addEventListener('click', function () {
    openPairingModal(1);
  });

  btnSearchDevices.addEventListener('click', async function () {
    btnSearchDevices.disabled = true;
    pairingStep1Feedback.hidden = true;
    pairingTroubleshoot.hidden = true;
    pairingStep2Error.hidden = true;
    btnRetryPairing.hidden = true;

    try {
      var result = await ble.pair();
      applyBleConnected(result);
      closePairingModal();
    } catch (err) {
      // Handled via ble.onStateChange.
    } finally {
      btnSearchDevices.disabled = false;
    }
  });

  modalBtnTogglePassword.addEventListener('click', function () {
    var showing = modalWifiPassword.type === 'text';
    modalWifiPassword.type = showing ? 'password' : 'text';
    modalBtnTogglePassword.textContent = showing ? 'Show' : 'Hide';
    modalBtnTogglePassword.setAttribute('aria-pressed', showing ? 'false' : 'true');
  });

  modalWifiForm.addEventListener('submit', async function (event) {
    event.preventDefault();
    var ssid = modalWifiSsid.value.trim();
    var password = modalWifiPassword.value;
    if (!ssid) {
      return;
    }

    modalBtnWifiSubmit.disabled = true;
    modalBtnWifiSubmit.textContent = 'Saving...';
    pairingStep3Feedback.textContent = 'Sending optional Wi-Fi credentials to ESP32...';
    pairingStep3Feedback.classList.remove('is-error');
    pairingStep3Feedback.hidden = false;
    setStatusBreakdown(null, 'Connecting...', null);

    try {
      await ble.sendWifiCredentials(ssid, password);
    } catch (err) {
      var msg = err && err.message ? err.message : 'Failed to send Wi-Fi credentials.';
      modalBtnWifiSubmit.disabled = false;
      modalBtnWifiSubmit.textContent = 'Save Wi-Fi to ESP32';
      pairingStep3Feedback.textContent = msg;
      pairingStep3Feedback.classList.add('is-error');
      pairingStep3Feedback.hidden = false;
      setStatusBreakdown(null, 'Failed', null);
    }
  });

  btnForgetDevice.addEventListener('click', function () {
    ble.disconnect();
    storage.clear();
    savedDevice = null;
    setOfflineState();
    renderSavedDeviceSection();
    setStatusBreakdown('Not Connected', 'Not Configured', 'Offline');
    setConnectionBadge('No Saved Device', 'Saved device cleared. Pair your ESP32 via Bluetooth.');
    setStatusMessage('', false);
  });

  async function executeBleCommand(command, activeButton) {
    if (isBusy || !isDeviceOnline || !ble.isConnected()) {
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
      await ble.sendOutletCommand(command);
      setStatusMessage('', false);
    } catch (err) {
      applyHardwareState(outletState);
      var message = err && err.message ? err.message : 'Bluetooth command failed.';
      setStatusMessage('Command failed: ' + message, true);
    } finally {
      isBusy = false;
      setControlsDisabled(!isDeviceOnline);
    }
  }

  btnOutlet1.addEventListener('click', function () {
    if (outletState.outlet1 === null) return;
    executeBleCommand(outletState.outlet1 ? 'OUTLET1_OFF' : 'OUTLET1_ON', btnOutlet1);
  });

  btnOutlet2.addEventListener('click', function () {
    if (outletState.outlet2 === null) return;
    executeBleCommand(outletState.outlet2 ? 'OUTLET2_OFF' : 'OUTLET2_ON', btnOutlet2);
  });

  btnAllOn.addEventListener('click', function () {
    executeBleCommand('ALL_ON', btnAllOn);
  });

  btnAllOff.addEventListener('click', function () {
    executeBleCommand('ALL_OFF', btnAllOff);
  });

  applyHardwareState(outletState);
  initializeOnLoad();
})();
