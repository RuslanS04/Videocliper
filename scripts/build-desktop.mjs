#!/usr/bin/env node
/**
 * Builds the Windows installer (Kesit-Setup-x.y.z.exe) and the portable EXE into ./release.
 *
 *   node scripts/build-desktop.mjs              # installer + portable
 *   node scripts/build-desktop.mjs --dir        # unpacked app only (for testing)
 *   options: --skip-next  --work=<dir>  --output=<dir>
 *
 * Runs on Windows as is. On Linux it additionally needs wine (wine64 and wine32).
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const options = Object.fromEntries(process.argv.slice(2).map((a) => a.replace(/^--/, "").split("=")).map(([k, v]) => [k, v ?? true]));
const WORK = path.resolve(options.work || path.join(ROOT, ".desktop-build"));
const OUTPUT = path.resolve(options.output || path.join(ROOT, "release"));
const ELECTRON = "45.8.2";
const BUILDER = "26.18.0";
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "desktop", "package.json"), "utf8"));

const run = (command, args, extra = {}) => execFileSync(command, args, { stdio: "inherit", cwd: ROOT, ...extra });
const copy = (from, to) => fs.cpSync(from, to, { recursive: true, dereference: true });
const step = (text) => console.log(`\n▶ ${text}`);

if (!options["skip-next"]) {
  step("Building the engine (Next.js standalone)");
  run(process.execPath, [path.join(ROOT, "node_modules", "next", "dist", "bin", "next"), "build"], {
    env: { ...process.env, KESIT_STANDALONE: "1", NEXT_TELEMETRY_DISABLED: "1" },
  });
}

step("Staging application files");
const standalone = path.join(ROOT, ".next", "standalone");
if (!fs.existsSync(path.join(standalone, "server.js"))) throw new Error("Standalone server missing; run without --skip-next");
const appDir = path.join(WORK, "app");
const serverDir = path.join(WORK, "server");
fs.rmSync(appDir, { recursive: true, force: true });
fs.rmSync(serverDir, { recursive: true, force: true });
fs.mkdirSync(appDir, { recursive: true });
for (const file of ["main.js", "preload.js", "splash.html", "assets", "package.json"]) copy(path.join(ROOT, "desktop", file), path.join(appDir, file));
copy(standalone, serverDir);
copy(path.join(ROOT, ".next", "static"), path.join(serverDir, ".next", "static"));
copy(path.join(ROOT, "public"), path.join(serverDir, "public"));
// Never ship local configuration (it contains the development database URL) or sources.
for (const entry of fs.readdirSync(serverDir)) {
  if (/^\.env|^(src|tests|scripts|desktop|release|\.desktop-build|tsconfig.*|\.shots|drizzle\.config\.json|eslint\.config\.mjs)$/.test(entry)) {
    fs.rmSync(path.join(serverDir, entry), { recursive: true, force: true });
  }
}
// Drop files the packaged engine never loads: next/image's native library, source maps,
// type declarations and PGlite's optional extension archives.
for (const dependency of ["@img", "sharp", "@emnapi"]) fs.rmSync(path.join(serverDir, "node_modules", dependency), { recursive: true, force: true });
for (const file of fs.readdirSync(path.join(serverDir, "node_modules"), { recursive: true }).map(String)) {
  const pgliteArchive = file.includes("pglite") && file.endsWith(".tar.gz");
  if (/\.(map|d\.ts|d\.cts|d\.mts)$/.test(file) || pgliteArchive) fs.rmSync(path.join(serverDir, "node_modules", file), { force: true });
}
const native = fs.readdirSync(serverDir, { recursive: true }).filter((f) => String(f).endsWith(".node"));
if (native.length) console.warn(`Warning: native modules found (they must match Windows): ${native.join(", ")}`);

step("Installing packaging tools");
fs.writeFileSync(path.join(WORK, "package.json"), JSON.stringify({ name: "kesit-build", private: true, devDependencies: { electron: ELECTRON, "electron-builder": BUILDER } }, null, 2));
const installed = (name, version) => {
  try {
    return JSON.parse(fs.readFileSync(path.join(WORK, "node_modules", name, "package.json"), "utf8")).version === version;
  } catch {
    return false;
  }
};
if (!installed("electron", ELECTRON) || !installed("electron-builder", BUILDER)) {
  run(process.platform === "win32" ? "npm.cmd" : "npm", ["install", "--no-audit", "--no-fund"], { cwd: WORK, shell: process.platform === "win32" });
}

const config = {
  appId: "com.kesit.app",
  productName: "Kesit",
  copyright: `Copyright © ${new Date().getFullYear()} Kesit`,
  electronVersion: ELECTRON,
  electronLanguages: ["tr", "en-US"],
  compression: "maximum",
  asar: true,
  npmRebuild: false,
  directories: { app: appDir, output: OUTPUT, buildResources: path.join(ROOT, "desktop", "build") },
  files: ["**/*"],
  // The engine runs from real files (utility process, PGlite WASM), so it lives outside app.asar.
  extraResources: [
    { from: serverDir, to: "server", filter: ["**/*"] },
    { from: path.join(serverDir, "node_modules"), to: "server/node_modules", filter: ["**/*"] },
  ],
  win: {
    target: [
      { target: "nsis", arch: ["x64"] },
      { target: "portable", arch: ["x64"] },
    ],
    icon: "icon.ico",
  },
  nsis: {
    oneClick: false,
    perMachine: false,
    allowElevation: true,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: "Kesit",
    installerLanguages: ["tr_TR", "en_US"],
    language: "1055",
    multiLanguageInstaller: true,
    displayLanguageSelector: true,
    installerSidebar: "installerSidebar.bmp",
    uninstallerSidebar: "installerSidebar.bmp",
    artifactName: "Kesit-Setup-${version}.exe",
    uninstallDisplayName: "Kesit",
    deleteAppDataOnUninstall: false,
    differentialPackage: false,
  },
  portable: { artifactName: "Kesit-Portable-${version}.exe" },
  publish: null,
};
const configFile = path.join(WORK, "builder.json");
fs.writeFileSync(configFile, JSON.stringify(config, null, 2));

step(`Packaging Kesit ${manifest.version} for Windows x64`);
run(
  process.execPath,
  [path.join(WORK, "node_modules", "electron-builder", "cli.js"), "--projectDir", WORK, "--config", configFile, "--win", ...(options.dir ? ["dir"] : []), "--x64", "--publish", "never"],
  { cwd: WORK, env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false" } },
);

if (!options.dir) fs.rmSync(path.join(OUTPUT, "win-unpacked"), { recursive: true, force: true });
step("Done");
for (const file of fs.readdirSync(OUTPUT)) {
  const full = path.join(OUTPUT, file);
  if (/\.(blockmap|yml|yaml)$/.test(file)) fs.rmSync(full, { force: true });
  else if (file.endsWith(".exe")) console.log(`  ${file}  ${(fs.statSync(full).size / 2 ** 20).toFixed(1)} MB`);
}
