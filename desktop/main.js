"use strict";
/**
 * Kesit desktop shell. Starts the bundled engine (a Next.js server) on a random loopback port with a
 * per-launch secret, shows it in a locked-down window and provides the native integrations.
 */
const { app, BrowserWindow, Menu, clipboard, dialog, ipcMain, nativeTheme, screen, session, shell, utilityProcess } = require("electron");
const crypto = require("node:crypto");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");

const APP_ID = "com.kesit.app";
const serverDir = process.env.KESIT_SERVER_DIR || (app.isPackaged ? path.join(process.resourcesPath, "server") : path.join(__dirname, "..", ".next", "standalone"));
const icon = path.join(__dirname, "assets", "icon.png");
const MEDIA_EXTENSIONS = ["mp4", "mkv", "webm", "mov", "m4v", "avi", "flv", "wmv", "ts", "mpg", "mpeg", "3gp", "gif", "mp3", "m4a", "aac", "wav", "flac", "ogg", "opus", "srt"];
const THEMES = {
  dark: { color: "#0b0c12", symbolColor: "#eef0f7" },
  light: { color: "#f3f4f8", symbolColor: "#14151d" },
};

const TEXT = {
  tr: {
    busy: "İndirmeler hâlâ sürüyor",
    busyDetail: "Kesit kapatılırsa devam eden indirmeler yarıda kalır.",
    quit: "Yine de kapat",
    stay: "Açık kalsın",
    failed: "Kesit başlatılamadı",
    crashed: "Kesit motoru beklenmedik şekilde durdu",
  },
  en: {
    busy: "Downloads are still running",
    busyDetail: "Closing Kesit will interrupt them.",
    quit: "Quit anyway",
    stay: "Keep running",
    failed: "Kesit could not start",
    crashed: "The Kesit engine stopped unexpectedly",
  },
};
const language = () => (app.getLocale().toLowerCase().startsWith("en") ? "en" : "tr");

app.setAppUserModelId(APP_ID);
if (process.env.KESIT_USER_DATA) app.setPath("userData", process.env.KESIT_USER_DATA);

let mainWindow = null;
let splash = null;
let engine = null;
let origin = "";
let token = "";
let quitting = false;

const logPath = () => path.join(app.getPath("userData"), "logs", "engine.log");

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

function downloadsDir() {
  try {
    return path.join(app.getPath("downloads"), "Kesit");
  } catch {
    return path.join(app.getPath("home"), "Kesit");
  }
}

function openLog() {
  const file = logPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (fs.existsSync(file) && fs.statSync(file).size > 5 * 1024 * 1024) fs.renameSync(file, `${file}.old`);
  return fs.createWriteStream(file, { flags: "a" });
}

async function engineRequest(pathname, init = {}) {
  return fetch(`${origin}${pathname}`, {
    ...init,
    headers: { "x-kesit-token": token, "content-type": "application/json" },
    signal: AbortSignal.timeout(5000),
  });
}

async function startEngine() {
  const port = await freePort();
  token = crypto.randomBytes(32).toString("hex");
  origin = `http://127.0.0.1:${port}`;
  const env = {
    ...process.env,
    NODE_ENV: "production",
    PORT: String(port),
    HOSTNAME: "127.0.0.1",
    KESIT_DESKTOP: "1",
    KESIT_TOKEN: token,
    KESIT_DATA_DIR: app.getPath("userData"),
    KESIT_DOWNLOADS_DIR: process.env.KESIT_DOWNLOADS_DIR || downloadsDir(),
    KESIT_VERSION: app.getVersion(),
    NEXT_TELEMETRY_DISABLED: "1",
  };
  delete env.DATABASE_URL;
  delete env.ELECTRON_RUN_AS_NODE;
  const log = openLog();
  log.write(`\n=== Kesit ${app.getVersion()} ${new Date().toISOString()} ===\n`);
  engine = utilityProcess.fork(path.join(serverDir, "server.js"), [], { cwd: serverDir, env, stdio: "pipe", serviceName: "Kesit Engine" });
  engine.stdout?.on("data", (data) => log.write(data));
  engine.stderr?.on("data", (data) => log.write(data));
  let exitCode = null;
  engine.once("exit", (code) => {
    exitCode = code;
    if (!quitting && mainWindow) {
      dialog.showErrorBox(TEXT[language()].crashed, `Exit code ${code}. Log: ${logPath()}`);
      app.quit();
    }
  });
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    if (exitCode !== null) throw new Error(`Engine exited with code ${exitCode}. Log: ${logPath()}`);
    try {
      const response = await fetch(`${origin}/api/health`, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch {
      // Still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Engine did not respond. Log: ${logPath()}`);
}

const stateFile = () => path.join(app.getPath("userData"), "window-state.json");

function loadWindowState() {
  try {
    const state = JSON.parse(fs.readFileSync(stateFile(), "utf8"));
    const visible = screen.getAllDisplays().some(({ workArea }) => state.x < workArea.x + workArea.width - 100 && state.x + state.width > workArea.x + 100 && state.y >= workArea.y - 20 && state.y < workArea.y + workArea.height - 100);
    return visible ? state : { width: state.width, height: state.height, maximized: state.maximized };
  } catch {
    return {};
  }
}

function saveWindowState() {
  if (!mainWindow) return;
  try {
    fs.writeFileSync(stateFile(), JSON.stringify({ ...mainWindow.getNormalBounds(), maximized: mainWindow.isMaximized() }));
  } catch {
    // Not critical.
  }
}

function showSplash() {
  splash = new BrowserWindow({ width: 360, height: 240, frame: false, resizable: false, show: true, backgroundColor: "#0b0c12", icon, webPreferences: { sandbox: true } });
  void splash.loadFile(path.join(__dirname, "splash.html"));
}

async function confirmQuit() {
  try {
    const response = await engineRequest("/api/jobs");
    const { jobs } = await response.json();
    if (!jobs.some((job) => job.status === "running" || job.status === "queued")) return true;
  } catch {
    return true;
  }
  const text = TEXT[language()];
  const { response } = await dialog.showMessageBox(mainWindow, {
    type: "warning",
    buttons: [text.stay, text.quit],
    defaultId: 0,
    cancelId: 0,
    message: text.busy,
    detail: text.busyDetail,
  });
  return response === 1;
}

function createWindow() {
  const state = loadWindowState();
  mainWindow = new BrowserWindow({
    width: state.width || 1360,
    height: state.height || 880,
    x: state.x,
    y: state.y,
    minWidth: 980,
    minHeight: 640,
    show: false,
    title: "Kesit",
    icon,
    backgroundColor: THEMES.dark.color,
    autoHideMenuBar: true,
    ...(process.platform === "darwin" ? { titleBarStyle: "hiddenInset" } : { titleBarStyle: "hidden", titleBarOverlay: { ...THEMES.dark, height: 55 } }),
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  if (state.maximized) mainWindow.maximize();

  const contents = mainWindow.webContents;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  contents.on("will-navigate", (event, url) => {
    if (!url.startsWith(origin)) event.preventDefault();
  });
  contents.on("context-menu", (_event, params) => {
    if (!params.isEditable && !params.selectionText) return;
    Menu.buildFromTemplate([
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { type: "separator" },
      { role: "selectAll" },
    ]).popup();
  });
  contents.on("render-process-gone", () => mainWindow?.reload());

  mainWindow.once("ready-to-show", () => {
    mainWindow.show();
    splash?.destroy();
    splash = null;
  });
  mainWindow.on("close", (event) => {
    saveWindowState();
    if (quitting) return;
    event.preventDefault();
    void confirmQuit().then((ok) => {
      if (ok) app.quit();
    });
  });
  mainWindow.on("closed", () => (mainWindow = null));
  return mainWindow.loadURL(origin);
}

function registerIpc() {
  const trusted = (event) => event.senderFrame?.url.startsWith(`${origin}/`);
  const handle = (channel, run) =>
    ipcMain.handle(channel, (event, ...args) => {
      if (!trusted(event)) throw new Error("Blocked");
      return run(...args);
    });
  const pick = async (options) => {
    const result = await dialog.showOpenDialog(mainWindow, options);
    return result.canceled ? null : result.filePaths[0];
  };
  handle("pick-folder", (current) => pick({ defaultPath: typeof current === "string" ? current : undefined, properties: ["openDirectory", "createDirectory"] }));
  handle("pick-video", () => pick({ properties: ["openFile"], filters: [{ name: "Video / Audio", extensions: MEDIA_EXTENSIONS }, { name: "*", extensions: ["*"] }] }));
  handle("pick-cookies", () => pick({ properties: ["openFile"], filters: [{ name: "cookies.txt", extensions: ["txt"] }] }));
  handle("open-path", async (file) => {
    // Only media files and folders can be opened from the window.
    if (typeof file !== "string" || !path.isAbsolute(file) || !fs.existsSync(file)) return "File not found";
    const isFolder = fs.statSync(file).isDirectory();
    if (!isFolder && !MEDIA_EXTENSIONS.includes(path.extname(file).slice(1).toLowerCase())) return "Unsupported file type";
    return shell.openPath(file);
  });
  handle("reveal-path", (file) => {
    if (typeof file === "string" && fs.existsSync(file)) shell.showItemInFolder(path.resolve(file));
  });
  handle("open-external", (url) => (typeof url === "string" && url.startsWith("https://") ? shell.openExternal(url) : undefined));
  handle("read-clipboard", () => clipboard.readText());
  ipcMain.on("set-theme", (event, theme) => {
    if (!trusted(event) || !THEMES[theme]) return;
    nativeTheme.themeSource = theme;
    try {
      mainWindow?.setTitleBarOverlay({ ...THEMES[theme], height: 55 });
      mainWindow?.setBackgroundColor(THEMES[theme].color);
    } catch {
      // Not supported on this platform.
    }
  });
  ipcMain.on("set-progress", (event, value) => {
    if (trusted(event) && typeof value === "number") mainWindow?.setProgressBar(value < 0 ? -1 : Math.min(1, value));
  });
}

async function launch() {
  await app.whenReady();
  if (process.platform !== "darwin") Menu.setApplicationMenu(null);
  showSplash();
  registerIpc();
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(["notifications", "clipboard-read", "clipboard-sanitized-write", "fullscreen"].includes(permission)),
  );
  try {
    await startEngine();
    await session.defaultSession.cookies.set({ url: origin, name: "kesit_token", value: token, httpOnly: true, sameSite: "strict" });
    await createWindow();
  } catch (error) {
    splash?.destroy();
    dialog.showErrorBox(TEXT[language()].failed, String(error?.message ?? error));
    app.exit(1);
  }
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", (event) => {
    if (quitting) return;
    event.preventDefault();
    quitting = true;
    // Let the engine stop its yt-dlp/FFmpeg processes before it is terminated.
    void (engine ? engineRequest("/api/system", { method: "POST", body: JSON.stringify({ action: "shutdown" }) }).catch(() => {}) : Promise.resolve()).finally(() => {
      engine?.kill();
      app.quit();
    });
  });
  void launch();
}
