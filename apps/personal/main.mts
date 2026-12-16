import { app, BrowserWindow, dialog, Menu, nativeTheme, Notification, shell, Tray } from "electron";
import { Console } from "node:console";
import { createWriteStream, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { startDesk } from "./host.mjs";
import { desktopLink } from "./workflow/desk.mjs";

const name = "Devis Personal";
const icon = join(import.meta.dirname, "icon.ico");
const data = join(app.getPath("appData"), name);
app.setName(name);
app.setAppUserModelId("Devis.Personal.Desktop");
app.setPath("userData", data);
nativeTheme.themeSource = "dark";
process.env.ADO_PR_OPS_WORK_DIR = join(data, "sdk");
process.env.ADO_PR_OPS_NO_SHARED_PLAYWRIGHT = "1";

// A Windows launcher can exit and close its console pipes while the tray app is still running.
let fallbackLog: Console | undefined;
function onConsoleError(error: NodeJS.ErrnoException) {
    if (error.code !== "EPIPE") throw error;
    if (fallbackLog) return;
    mkdirSync(data, { recursive: true });
    fallbackLog = new Console(createWriteStream(join(data, "personal.log"), { flags: "w", mode: 0o600 }));
    console.log = console.info = fallbackLog.log;
    console.warn = fallbackLog.warn;
    console.error = fallbackLog.error;
    fallbackLog.info("Launcher disconnected. Continuing with local logging.");
}
process.stdout.on("error", onConsoleError);
process.stderr.on("error", onConsoleError);

let window: BrowserWindow | undefined;
let tray: Tray | undefined;
let desk: Awaited<ReturnType<typeof startDesk>> | undefined;
let quitting = false;

function show() {
    if (window?.isMinimized()) window.restore();
    window?.show();
    window?.focus();
}

async function open() {
    desk = await startDesk({
        data,
        planWorkspace: process.argv.find(arg => arg.startsWith("--plan-workspace="))?.slice("--plan-workspace=".length),
        dailyReview: process.argv.includes("--daily-review"),
        version: app.isPackaged ? app.getVersion() : "Local build",
        copilotHome: process.env.COPILOT_HOME || join(homedir(), ".copilot"),
        appData: app.getPath("appData"),
        openSession: href => shell.openExternal(href),
        async chooseWorkspace() {
            const pick = await dialog.showOpenDialog({
                title: "Choose the folder containing Knowledge and NoobsGuide", properties: ["openDirectory"],
            });
            return pick.canceled ? null : pick.filePaths[0] ?? null;
        },
        async openDocument(path) {
            const error = await shell.openPath(path);
            if (error) throw new Error(error);
        },
        notify(item, sound) {
            if (!Notification.isSupported() || (!sound && item.session === "ready")) return;
            const notification = new Notification({ title: item.title, body: item.session === "ready" ? "Copilot has a new reply." : "Needs your attention.", silent: !sound, icon });
            notification.on("click", show);
            notification.show();
        },
    });
    window = new BrowserWindow({
        width: 1210, height: 840, minWidth: 740, minHeight: 520, show: false, title: name, icon,
        backgroundColor: "#1f1f1f", autoHideMenuBar: true,
        titleBarStyle: "hidden",
        titleBarOverlay: { color: "#181818", symbolColor: "#cccccc", height: 35 },
        webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    window.removeMenu();
    window.on("focus", () => desk?.activate());
    window.webContents.setWindowOpenHandler(({ url }) => {
        const target = new URL(url);
        if ((target.protocol === "https:" && !target.username && !target.password) || desktopLink.test(url)) {
            void shell.openExternal(url).catch(error => dialog.showErrorBox(name, error.message));
        }
        return { action: "deny" };
    });
    window.webContents.on("will-navigate", event => event.preventDefault());
    window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    window.on("close", event => {
        if (quitting) return;
        event.preventDefault();
        window?.hide();
    });
    tray = new Tray(icon);
    tray.setToolTip(name);
    tray.setContextMenu(Menu.buildFromTemplate([{ label: "Open Devis Personal", click: show }, { type: "separator" }, { role: "quit" }]));
    tray.on("click", show);
    await window.loadURL(desk.url);
    show();
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
    app.on("second-instance", show);
    app.on("activate", show);
    app.on("before-quit", event => {
        if (quitting || !desk) return;
        event.preventDefault();
        quitting = true;
        tray?.destroy();
        void desk.close().finally(() => app.quit());
    });
    void app.whenReady().then(open).catch(error => {
        dialog.showErrorBox(name, error.message);
        app.quit();
    });
}
