const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("cashgrabDesktop", {
  selectFolder: () => ipcRenderer.invoke("cashgrab:select-folder")
});
