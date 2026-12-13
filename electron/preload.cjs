const { contextBridge } = require('electron');

contextBridge.exposeInMainWorld('spriteCutterDesktop', {
  isDesktop: true,
  platform: process.platform,
});
