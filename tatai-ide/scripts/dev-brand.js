#!/usr/bin/env node
/**
 * Development only, macOS only.
 * `electron .` runs the stock Electron.app, so the Dock and menu bar show
 * "Electron" and its atom icon. This rebrands that local copy (inside
 * node_modules, never shipped) so the dev app looks like the packaged one:
 *   - the bundle is renamed, because the Dock label is the bundle's file name
 *   - the bundle's name keys and icon file are replaced
 * Safe to re-run; a fresh `npm install` simply restores the stock copy.
 */
const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

if (process.platform !== "darwin") process.exit(0);

const NAME = require("../package.json").productName || "tatAI Code IDE";
const electronDir = path.join(__dirname, "..", "node_modules", "electron");
const dist = path.join(electronDir, "dist");
const stock = path.join(dist, "Electron.app");
const branded = path.join(dist, `${NAME}.app`);

try {
  if (fs.existsSync(stock) && !fs.existsSync(branded)) fs.renameSync(stock, branded);
  if (!fs.existsSync(branded)) process.exit(0);

  // The electron launcher finds its binary through this file.
  fs.writeFileSync(path.join(electronDir, "path.txt"), `${NAME}.app/Contents/MacOS/Electron`);

  const plist = path.join(branded, "Contents", "Info.plist");
  for (const key of ["CFBundleName", "CFBundleDisplayName"]) {
    execFileSync("plutil", ["-replace", key, "-string", NAME, plist]);
  }

  const icon = path.join(__dirname, "..", "build", "icon.icns");
  if (fs.existsSync(icon)) fs.copyFileSync(icon, path.join(branded, "Contents", "Resources", "electron.icns"));

  // Tell macOS the bundle changed so it drops its cached name and icon.
  const now = new Date();
  fs.utimesSync(branded, now, now);
  const lsregister = "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";
  if (fs.existsSync(lsregister)) execFileSync(lsregister, ["-f", branded]);
} catch (e) {
  console.warn("dev-brand: could not rebrand the dev app:", e.message);
}
