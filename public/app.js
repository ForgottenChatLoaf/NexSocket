/**
 * NexSocket UI Controller (BLE-First Architecture)
 * Primary transport: Phone browser -> BLE -> ESP32 -> GPIO outputs.
 * Provides verified command execution, auto-reconnection, device management,
 * diagnostics, and confirmed activity history.
 */
(function () {
  'use strict';

  var storage = window.NexSocketStorage;
  var ble = window.NexSocketBleProvisioning.CLIENT;

  var connectionStateEl = document.getElementById('connection-state');
  var connectionDetailEl = document.getElementById('connection-detail');
  var savedDeviceBox = document.getElementById('saved-device-box');
  var deviceSelectorWrap = document.getElementById('device-selector-wrap');
  var deviceSelector = document.getElementById('device-selector');
  var savedDeviceNameEl = document.getElementById('saved-device-name');
  var btnRenameDevice = document.getElementById('btn-rename-device');
  var renameForm = document.getElementById('rename-form');
  var renameInput = document.getElementById('rename-input');
  var savedDeviceStatusEl = document.getElementById('saved-device-status');
  var savedDeviceIdEl = document.getElementById('saved-device-id');
  var wifiStatusTextEl = document.getElementById('wifi-status-text');
  var bleStatusTextEl = document.getElementById('ble-status-text');

  var unsavedBreakdown = document.getElementById('unsaved-breakdown');
  var unsavedBleTextEl = document.getElementById('unsaved-ble-text');
  var unsavedWifiTextEl = document.getElementById('unsaved-wifi-text');
  var deviceStatusTextEl = document.getElementById('device-status-text');

  var btnReconnectDevice = document.getElementById('btn-reconnect-device');
  var btnDisconnectDevice = document.getElementById('btn-disconnect-device');
  var btnPairDevice = document.getElementById('btn-pair-device');
  var btnOptionalWifi = document.getElementById('btn-optional-wifi');
  var btnForgetDevice = document.getElementById('btn-forget-device');

  var diagnosticsDrawer = document.getElementById('diagnostics-drawer');
  var diagDeviceName = document.getElementById('diag-device-name');
  var diagDeviceId = document.getElementById('diag-device-id');
  var diagConnStatus = document.getElementById('diag-conn-status');
  var diagLastConnected = document.getElementById('diag-last-connected');
  var diagLastSync = document.getElementById('diag-last-sync');
  var diagReconnectAttempts = document.getElementById('diag-reconnect-attempts');
  var diagFirmware = document.getElementById('diag-firmware');
  var diagWifiStatus = document.getElementById('diag-wifi-status');

  var historyDrawer = document.getElementById('history-drawer');
  var historyListEl = document.getElementById('history-list');

  var outlet1Card = document.getElementById('outlet-1-card');
  var outlet1Badge = document.getElementById('outlet-1-badge');
  var outlet1Stale = document.getElementById('outlet-1-stale');
  var btnOutlet1 = document.getElementById('btn-outlet-1');

  var outlet2Card = document.getElementById('outlet-2-card');
  var outlet2Badge = document.getElementById('outlet-2-badge');
  var outlet2Stale = document.getElementById('outlet-2-stale');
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
  var lastKnownState = { outlet1: null, outlet2: null };
  var isBusy = false;
  var isDeviceOnline = false;
  var currentConnectionLabel = 'No Saved Device';
  var currentWifiLabel = 'Not Configured';
  var savedDevice = storage.getActive();
  var currentModalStep = 1;

  function formatTimestamp(iso) {
    if (!iso) return 'Not available';
    try {
      var d = new Date(iso);
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) {
      return iso;
    }
  }

  function recordHistory(type, result, outlet) {
    if (!savedDevice || !savedDevice.deviceId) return;
    storage.appendHistory(savedDevice.deviceId, {
      type: type,
      result: result || 'Success',
      outlet: outlet || null,
    });
    savedDevice = storage.getActive();
    renderHistory();
  }

  function renderDiagnostics() {
    if (!savedDevice) {
      diagnosticsDrawer.hidden = true;
      return;
    }
    diagnosticsDrawer.hidden = false;
    diagDeviceName.textContent = savedDevice.friendlyName || savedDevice.deviceName || 'Not available';
    diagDeviceId.textContent = savedDevice.deviceId || 'Not available';
    diagConnStatus.textContent = currentConnectionLabel;
    diagLastConnected.textContent = formatTimestamp(savedDevice.lastConnectedAt);
    diagLastSync.textContent = formatTimestamp(savedDevice.lastSyncedAt);
    diagReconnectAttempts.textContent = String(ble.getReconnectAttempts());
    diagFirmware.textContent = savedDevice.firmwareVersion || 'Not available';
    diagWifiStatus.textContent = currentWifiLabel || 'Not Configured';
  }

  function renderHistory() {
    if (!savedDevice) {
      historyDrawer.hidden = true;
      return;
    }
    historyDrawer.hidden = false;
    var items = Array.isArray(savedDevice.history) ? savedDevice.history : [];
    historyListEl.innerHTML = '';

    if (items.length === 0) {
      var emptyLi = document.createElement('li');
      emptyLi.className = 'history-item';
      emptyLi.textContent = 'No confirmed events yet.';
      historyListEl.appendChild(emptyLi);
      return;
    }

    for (var i = 0; i < items.length; i += 1) {
      var entry = items[i];
      var li = document.createElement('li');
      li.className = 'history-item' + (entry.result === 'Failed' ? ' is-failed' : '');

      var labelSpan = document.createElement('span');
      labelSpan.className = 'history-event';
      labelSpan.textContent = entry.type + (entry.result === 'Failed' ? ' (Failed)' : '');

      var metaSpan = document.createElement('span');
      metaSpan.className = 'history-meta';
      metaSpan.textContent = formatTimestamp(entry.timestamp);

      li.appendChild(labelSpan);
      li.appendChild(metaSpan);
      historyListEl.appendChild(li);
    }
  }

  function renderDeviceSelector() {
    var all = storage.getAll();
    if (all.length <= 1) {
      deviceSelectorWrap.hidden = true;
      return;
    }
    deviceSelectorWrap.hidden = false;
    deviceSelector.innerHTML = '';
    for (var i = 0; i < all.length; i += 1) {
      var opt = document.createElement('option');
      opt.value = all[i].deviceId;
      opt.textContent = (all[i].friendlyName || all[i].deviceName) + ' (' + all[i].deviceId + ')';
      if (savedDevice && all[i].deviceId === savedDevice.deviceId) {
        opt.selected = true;
      }
      deviceSelector.appendChild(opt);
    }
  }

  function setConnectionBadge(stateText, detailText) {
    var displayBadge =
      stateText === 'Pairing Cancelled' ? (savedDevice ? 'Saved Device' : 'No Saved Device') : stateText;
    currentConnectionLabel = displayBadge;
    connectionStateEl.textContent = displayBadge;
    connectionStateEl.classList.toggle('is-online', displayBadge === 'Connected');
    connectionStateEl.classList.toggle(
      'is-progress',
      displayBadge === 'Checking Device' ||
        displayBadge === 'Connecting' ||
        displayBadge === 'Reconnecting'
    );
    connectionStateEl.classList.toggle(
      'is-error',
      displayBadge === 'Connection Error' || displayBadge === 'Offline'
    );
    if (typeof detailText === 'string') {
      connectionDetailEl.textContent = detailText;
    }
    renderDiagnostics();
  }

  function setStatusBreakdown(bleText, wifiText, deviceText) {
    if (bleText !== null) {
      bleStatusTextEl.textContent = bleText;
      unsavedBleTextEl.textContent = bleText;
    }
    if (wifiText !== null) {
      currentWifiLabel = wifiText;
      wifiStatusTextEl.textContent = wifiText;
      unsavedWifiTextEl.textContent = wifiText;
    }
    if (deviceText !== null) {
      deviceStatusTextEl.textContent = deviceText;
      savedDeviceStatusEl.textContent = deviceText;
    }
    renderDiagnostics();
  }

  function renderSavedDeviceSection() {
    if (!savedDevice) {
      savedDeviceBox.hidden = true;
      unsavedBreakdown.hidden = false;
      diagnosticsDrawer.hidden = true;
      historyDrawer.hidden = true;
      renameForm.hidden = true;
      btnPairDevice.textContent = 'Pair Device';
      btnForgetDevice.hidden = true;
      btnReconnectDevice.hidden = true;
      btnDisconnectDevice.hidden = true;
      btnOptionalWifi.hidden = true;
      return;
    }

    savedDeviceBox.hidden = false;
    unsavedBreakdown.hidden = true;
    savedDeviceNameEl.textContent = savedDevice.friendlyName || savedDevice.deviceName || 'NexSocket_01';
    savedDeviceIdEl.textContent = savedDevice.deviceId || '--';
    btnPairDevice.textContent = 'Pair New Device';
    btnForgetDevice.hidden = false;
    btnDisconnectDevice.hidden = !isDeviceOnline;
    btnReconnectDevice.hidden = isDeviceOnline;
    btnOptionalWifi.hidden = !isDeviceOnline || !ble.wifiConfigChar;

    renderDeviceSelector();
    renderDiagnostics();
    renderHistory();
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

  function renderOutletCard(cardEl, badgeEl, staleEl, btnEl, stateVal, lastVal, pendingLabel) {
    var isUnknown = stateVal === null || typeof stateVal !== 'boolean';
    var isOn = stateVal === true;

    cardEl.classList.toggle('is-on', isOn);
    cardEl.classList.toggle('is-unknown', isUnknown);

    if (isUnknown) {
      badgeEl.textContent = 'UNKNOWN';
      btnEl.setAttribute('aria-pressed', 'false');
      btnEl.textContent = pendingLabel || 'Unavailable';
      if (lastVal !== null && typeof lastVal === 'boolean') {
        staleEl.textContent = 'Last known: ' + (lastVal ? 'ON' : 'OFF') + ' (stale)';
        staleEl.hidden = false;
      } else {
        staleEl.hidden = true;
      }
      return;
    }

    staleEl.hidden = true;
    badgeEl.textContent = isOn ? 'ON' : 'OFF';
    btnEl.setAttribute('aria-pressed', isOn ? 'true' : 'false');
    btnEl.textContent = pendingLabel || (isOn ? 'Turn Off' : 'Turn On');
  }

  function applyHardwareState(nextState) {
    outletState.outlet1 = nextState.outlet1;
    outletState.outlet2 = nextState.outlet2;
    if (typeof nextState.outlet1 === 'boolean') {
      lastKnownState.outlet1 = nextState.outlet1;
    }
    if (typeof nextState.outlet2 === 'boolean') {
      lastKnownState.outlet2 = nextState.outlet2;
    }
    renderOutletCard(outlet1Card, outlet1Badge, outlet1Stale, btnOutlet1, outletState.outlet1, lastKnownState.outlet1);
    renderOutletCard(outlet2Card, outlet2Badge, outlet2Stale, btnOutlet2, outletState.outlet2, lastKnownState.outlet2);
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

  function applyBleConnected(result, isAutoReconnect) {
    var outletData = result.outletState;
    var nowIso = new Date().toISOString();
    isDeviceOnline = true;

    savedDevice = storage.save({
      deviceId: outletData.deviceId || (savedDevice && savedDevice.deviceId) || 'NXS-01',
      bleDeviceId: result.bleDeviceId || (savedDevice && savedDevice.bleDeviceId) || '',
      deviceName: result.deviceName || 'NexSocket_01',
      lastIp: (result.wifiStatus && result.wifiStatus.ip) || (savedDevice && savedDevice.lastIp) || '',
      hostname: (result.wifiStatus && result.wifiStatus.hostname) || (savedDevice && savedDevice.hostname) || '',
      lastConnectedAt: nowIso,
      lastSyncedAt: nowIso,
    });

    applyHardwareState({ outlet1: outletData.outlet1, outlet2: outletData.outlet2 });
    setControlsDisabled(false);
    setStatusBreakdown('Connected', null, 'Online');
    setConnectionBadge('Connected', 'Bluetooth control is ready.');
    setStatusMessage('', false);
    recordHistory(isAutoReconnect ? 'Automatic reconnection succeeded' : 'Device connected', 'Success');
    recordHistory('Device state synchronized', 'Success');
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
        applyBleConnected(reconnected, true);
        return;
      }
    } catch (err) {
      recordHistory('Automatic reconnection failed', 'Failed');
    }

    setOfflineState();
    btnReconnectDevice.hidden = false;
    setStatusBreakdown('Not Connected', 'Optional', 'Offline');
    setConnectionBadge('Saved Device', 'Tap Reconnect to connect over Bluetooth.');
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
          bleDeviceId: savedDevice.bleDeviceId,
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
    if (savedDevice) {
      savedDevice = storage.save({
        deviceId: savedDevice.deviceId,
        lastSyncedAt: new Date().toISOString(),
      });
    }
    applyHardwareState({ outlet1: nextState.outlet1, outlet2: nextState.outlet2 });
    renderDiagnostics();
  };

  ble.onWifiStatus = function (status) {
    handleOptionalWifiStatus(status);
  };

  ble.onStateChange = function (state, detail, code) {
    setConnectionBadge(state, detail);

    if (state === 'Connecting') {
      setStatusBreakdown('Connecting...', null, null);
      if (!pairingModal.hidden && code !== 'DISCOVERY') {
        showModalStep(2);
      }
    } else if (state === 'Reconnecting') {
      setOfflineState();
      setStatusBreakdown('Reconnecting...', null, 'Offline');
      if (code === 'UNEXPECTED_DISCONNECT') {
        recordHistory('Device disconnected unexpectedly', 'Failed');
      }
    } else if (state === 'Connected') {
      setStatusBreakdown('Connected', null, 'Online');
      if (code === 'RECONNECTED' && savedDevice) {
        savedDevice = storage.save({
          deviceId: savedDevice.deviceId,
          lastConnectedAt: new Date().toISOString(),
          lastSyncedAt: new Date().toISOString(),
        });
        isDeviceOnline = true;
        setControlsDisabled(false);
        renderSavedDeviceSection();
        recordHistory('Automatic reconnection succeeded', 'Success');
      }
    } else if (state === 'Disconnected') {
      setOfflineState();
      setStatusBreakdown('Disconnected', null, 'Offline');
      if (code === 'USER_DISCONNECTED') {
        recordHistory('Device disconnected', 'Success');
      }
    } else if (state === 'Offline') {
      setOfflineState();
      setStatusBreakdown('Offline', null, 'Offline');
      if (code === 'RECONNECT_EXHAUSTED') {
        recordHistory('Automatic reconnection failed', 'Failed');
      }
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
    }
  };

  deviceSelector.addEventListener('change', function () {
    var nextId = deviceSelector.value;
    if (ble.isConnected()) {
      ble.disconnect();
    }
    savedDevice = storage.setActive(nextId);
    lastKnownState = { outlet1: null, outlet2: null };
    setOfflineState();
    renderSavedDeviceSection();
    setConnectionBadge('Saved Device', 'Tap Reconnect to connect to ' + (savedDevice.friendlyName || savedDevice.deviceName) + '.');
  });

  btnRenameDevice.addEventListener('click', function () {
    if (!savedDevice) return;
    renameForm.hidden = !renameForm.hidden;
    if (!renameForm.hidden) {
      renameInput.value = savedDevice.friendlyName || savedDevice.deviceName || '';
      renameInput.focus();
    }
  });

  renameForm.addEventListener('submit', function (event) {
    event.preventDefault();
    if (!savedDevice) return;
    var updated = storage.renameDevice(savedDevice.deviceId, renameInput.value);
    if (updated) {
      savedDevice = updated;
      renameForm.hidden = true;
      renderSavedDeviceSection();
    }
  });

  btnPairDevice.addEventListener('click', function () {
    openPairingModal(1);
  });

  btnDisconnectDevice.addEventListener('click', function () {
    ble.disconnect();
  });

  btnReconnectDevice.addEventListener('click', async function () {
    btnReconnectDevice.disabled = true;
    try {
      var result = await ble.reconnect(savedDevice);
      if (result) {
        applyBleConnected(result, false);
        return;
      }
      openPairingModal(1);
    } catch (err) {
      setOfflineState();
      recordHistory('Manual reconnection failed', 'Failed');
      setConnectionBadge(
        'Offline',
        'Unable to reach your NexSocket. Check whether it is powered on and within Bluetooth range.'
      );
    } finally {
      btnReconnectDevice.disabled = false;
    }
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
      applyBleConnected(result, false);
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
    if (!savedDevice) return;
    var removedId = savedDevice.deviceId;
    ble.disconnect();
    savedDevice = storage.removeDevice(removedId);
    lastKnownState = { outlet1: null, outlet2: null };
    setOfflineState();
    renderSavedDeviceSection();
    setStatusBreakdown('Not Connected', 'Not Configured', 'Offline');
    if (savedDevice) {
      setConnectionBadge('Saved Device', 'Switched to ' + (savedDevice.friendlyName || savedDevice.deviceName) + '. Tap Reconnect.');
    } else {
      setConnectionBadge('No Saved Device', 'Device forgotten. Pair your ESP32 via Bluetooth.');
    }
    setStatusMessage('', false);
  });

  var COMMAND_HISTORY_LABELS = {
    OUTLET1_ON: { label: 'Outlet 1 turned ON', outlet: 1 },
    OUTLET1_OFF: { label: 'Outlet 1 turned OFF', outlet: 1 },
    OUTLET2_ON: { label: 'Outlet 2 turned ON', outlet: 2 },
    OUTLET2_OFF: { label: 'Outlet 2 turned OFF', outlet: 2 },
    ALL_ON: { label: 'Both outlets turned ON', outlet: 'all' },
    ALL_OFF: { label: 'Both outlets turned OFF', outlet: 'all' },
  };

  async function executeBleCommand(command, activeButton) {
    if (isBusy || !isDeviceOnline || !ble.isConnected()) {
      return;
    }

    isBusy = true;
    setControlsDisabled(true);
    setStatusMessage('Waiting for ESP32 confirmation...', false);

    if (activeButton === btnOutlet1) {
      renderOutletCard(outlet1Card, outlet1Badge, outlet1Stale, btnOutlet1, outletState.outlet1, lastKnownState.outlet1, 'Updating...');
    } else if (activeButton === btnOutlet2) {
      renderOutletCard(outlet2Card, outlet2Badge, outlet2Stale, btnOutlet2, outletState.outlet2, lastKnownState.outlet2, 'Updating...');
    }

    var meta = COMMAND_HISTORY_LABELS[command] || { label: command, outlet: null };

    try {
      var confirmed = await ble.sendOutletCommand(command);
      applyHardwareState({ outlet1: confirmed.outlet1, outlet2: confirmed.outlet2 });
      recordHistory(meta.label, 'Success', meta.outlet);
      setStatusMessage('Confirmed by ESP32.', false);
    } catch (err) {
      applyHardwareState(outletState);
      var message = err && err.message ? err.message : 'Command could not be verified.';
      recordHistory(meta.label, 'Failed', meta.outlet);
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
