"use strict";
// The only bridge between the page and native features (see src/lib/client/desktop.ts).
const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("kesit", {
  isDesktop: true,
  platform: process.platform,
  pickFolder: (current) => ipcRenderer.invoke("pick-folder", current),
  pickVideo: () => ipcRenderer.invoke("pick-video"),
  pickCookies: () => ipcRenderer.invoke("pick-cookies"),
  openPath: (file) => ipcRenderer.invoke("open-path", file),
  revealPath: (file) => ipcRenderer.invoke("reveal-path", file),
  openExternal: (url) => ipcRenderer.invoke("open-external", url),
  readClipboard: () => ipcRenderer.invoke("read-clipboard"),
  setTheme: (theme) => ipcRenderer.send("set-theme", theme),
  setProgress: (value) => ipcRenderer.send("set-progress", value),
  getPathForFile: (file) => {
    try {
      return webUtils.getPathForFile(file);
    } catch {
      return "";
    }
  },
});
