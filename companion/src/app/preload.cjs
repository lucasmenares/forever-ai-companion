'use strict';
const { contextBridge } = require('electron');

// Signals ui.html that the native Electron window reports its own close event,
// suppressing browser-only pagehide beacons.
contextBridge.exposeInMainWorld('__faicNative', true);
