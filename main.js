const { app, BrowserWindow, ipcMain, Tray, Menu, Notification, nativeImage, shell } = require('electron');
const path = require('path');
require('dotenv').config();
const { Orchestrator } = require('./src/orchestrator');
const { ApprovalGate } = require('./src/approval/gate');
const { uIOhook, UiohookKey } = require('uiohook-napi');

let mainWindow;
let overlayWindow;
let orchestrator;
let approvalGate;
let isPttActive = false;
let tray = null;
let isQuitting = false;
let globalKeyConfig = { pttKey: UiohookKey.AltRight }; // Could be loaded from DB later

function createOverlayWindow() {
  const { screen } = require('electron');
  const primaryDisplay = screen.getPrimaryDisplay();
  const { width, height } = primaryDisplay.workAreaSize;
  const overlayWidth = 150;
  const overlayHeight = 150;

  overlayWindow = new BrowserWindow({
    width: overlayWidth,
    height: overlayHeight,
    x: width - overlayWidth - 20,
    y: height - overlayHeight - 20,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    skipTaskbar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  
  overlayWindow.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));
  
  // Pass clicks through so it doesn't block other apps when active
  overlayWindow.setIgnoreMouseEvents(true);

  overlayWindow.on('closed', () => {
    overlayWindow = null;
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 980,
    height: 720,
    minWidth: 800,
    minHeight: 600,
    title: 'Personal AI Agent',
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));

  // Block in-app navigation / new windows from rendered content (XSS hardening).
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });

  // Background mode: closing the window hides to tray instead of quitting,
  // so reminders/scheduler keep running. Quit from the tray menu.
  mainWindow.on('close', (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  createOverlayWindow();
}

function setupGlobalKeyListener() {
  uIOhook.on('keydown', (e) => {
    if (e.keycode === globalKeyConfig.pttKey) {
      if (!isPttActive) {
        isPttActive = true;
        // Broadcast ptt:start
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('ptt:start');
          // Show overlay if main window is not focused
          if (!mainWindow.isFocused() && overlayWindow && !overlayWindow.isDestroyed()) {
            overlayWindow.showInactive();
          }
        }
      }
    }
  });

  uIOhook.on('keyup', (e) => {
    if (e.keycode === globalKeyConfig.pttKey) {
      if (isPttActive) {
        isPttActive = false;
        // Broadcast ptt:stop
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('ptt:stop');
        }
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          overlayWindow.hide();
        }
      }
    }
  });

  uIOhook.start();
}

app.whenReady().then(async () => {
  const dbPath = path.join(app.getPath('userData'), 'agent_memory.db');

  // 1. Initialize Orchestrator (creates DB, MemoryManager, session ID)
  orchestrator = new Orchestrator(dbPath);

  // 2. Initialize Approval Gate linked to Orchestrator DB and Window
  const { config } = require('./src/config');
  approvalGate = new ApprovalGate(orchestrator.db, () => mainWindow, config.approvalTimeoutMs);
  orchestrator.setApprovalGate(approvalGate);
  orchestrator.setEventSink((event) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('agent:event', event);
    }
  });

  // System tray (background mode)
  try {
    tray = new Tray(nativeImage.createEmpty());
    tray.setToolTip('Personal AI Agent');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Show', click: () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } } },
      { label: 'Quit', click: () => { isQuitting = true; app.quit(); } },
    ]));
    tray.on('click', () => { if (mainWindow) { mainWindow.show(); mainWindow.focus(); } });
  } catch (err) {
    console.warn('[Tray] unavailable:', err.message);
  }

  // Reminder poller: check every 30s, notify + mark done when due.
  setInterval(() => {
    try {
      for (const r of orchestrator.db.dueReminders()) {
        orchestrator.db.completeReminder(r.id);
        if (Notification.isSupported()) {
          new Notification({ title: 'Reminder', body: r.text }).show();
        }
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.webContents.send('agent:event', { type: 'reminder', text: r.text });
        }
      }
    } catch (err) {
      console.warn('[Reminders]', err.message);
    }
  }, 30000);

  // 3. Run maintenance in the background (non-blocking startup)
  const executeMaintenance = async () => {
    try {
      const result = await orchestrator.runMaintenance();
      if (result) {
        console.log(`[MemoryManager] Maintenance complete. Reclaimed: ${Math.round(result.reclaimedBytes / 1024)} KB`);
        if (result.overHardCap && mainWindow) {
          mainWindow.webContents.send('storage:over-hard-cap', orchestrator.getStorageHealth());
        }
      }
    } catch (err) {
      console.error('[MemoryManager] Maintenance error:', err);
    }
  };

  executeMaintenance();

  // 4. Recurring daily maintenance interval (24 hours)
  const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;
  setInterval(() => {
    console.log('[MemoryManager] Running scheduled daily maintenance...');
    executeMaintenance();
  }, MAINTENANCE_INTERVAL_MS);

  // ── IPC Handlers ────────────────────────────────────────────────────

  ipcMain.handle('chat:send-message', async (_event, message) => {
    return await orchestrator.handleUserMessage(message);
  });

  ipcMain.handle('chat:get-history', async () => {
    return orchestrator.getHistory();
  });

  ipcMain.handle('chat:clear-history', async () => {
    orchestrator.clearHistory();
    return { success: true };
  });

  ipcMain.handle('chat:get-sessions', async () => {
    return orchestrator.getSessions();
  });

  ipcMain.handle('chat:load-session', async (_event, sessionId) => {
    return orchestrator.loadSession(sessionId);
  });

  ipcMain.handle('chat:delete-session', async (_event, sessionId) => {
    return orchestrator.deleteSession(sessionId);
  });

  ipcMain.handle('chat:get-audit-logs', async () => {
    return orchestrator.getAuditLogs();
  });

  ipcMain.handle('storage:get-health', async () => {
    return orchestrator.getStorageHealth();
  });

  ipcMain.handle('chat:cancel', async () => {
    orchestrator.cancelCurrent();
    return { success: true };
  });

  ipcMain.handle('memory:list', async () => orchestrator.listFacts());
  ipcMain.handle('memory:delete', async (_event, id) => orchestrator.deleteFact(id));
  ipcMain.handle('reminders:list', async () => orchestrator.listReminders());

  // Approval modal response from renderer
  ipcMain.on('approval:response', (_event, { id, approved }) => {
    if (approvalGate) approvalGate.handleUserResponse(id, approved);
  });

  createWindow();

  // After window is ready, send initial storage health to renderer
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
  
  setupGlobalKeyListener();
});

app.on('before-quit', () => { isQuitting = true; });
app.on('window-all-closed', () => {
  // Stay alive in the tray for reminders/background work; quit via tray menu.
  if (isQuitting && process.platform !== 'darwin') app.quit();
});
