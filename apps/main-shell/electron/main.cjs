const { app, BrowserWindow, Menu, dialog, ipcMain, shell } = require("electron");
const path = require("path");

const MAIN_URL = process.env.BOARDROOM_MAIN_URL || "http://localhost:3002/";

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1180,
    minHeight: 760,
    title: "boardroom3",
    backgroundColor: "#c0c0c0",
    titleBarStyle: "hiddenInset",
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      preload: path.join(__dirname, "preload.cjs")
    }
  });

  Menu.setApplicationMenu(null);
  win.loadURL(MAIN_URL);
  win.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });
}

ipcMain.handle("cashgrab:select-folder", async () => {
  const result = await dialog.showOpenDialog({
    title: "Select workflow working directory",
    properties: ["openDirectory", "createDirectory"]
  });
  if (result.canceled || !result.filePaths.length) return "";
  return result.filePaths[0];
});

app.whenReady().then(createWindow);
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});
app.on("activate", () => {
  if (BrowserWindow.getAllWindows().length === 0) createWindow();
});
