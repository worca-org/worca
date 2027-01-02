import { app, BrowserWindow, Tray, Menu, shell, dialog, session, nativeImage, ipcMain, nativeTheme, systemPreferences } from 'electron';
import { homedir } from 'node:os';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDesktopController } from './src/controller.mjs';

createDesktopController({
  electron: { app, BrowserWindow, Tray, Menu, shell, dialog, session, nativeImage, ipcMain, nativeTheme, systemPreferences },
  platform: process.platform,
  argv: process.argv,
  env: process.env,
  home: homedir(),
  resourcesPath: process.resourcesPath,
  packaged: app.isPackaged,
  desktopDir: dirname(fileURLToPath(import.meta.url)),
}).start();
