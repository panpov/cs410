// Microsoft Edge is not part of Playwright's browser download. Fetch the
// official Mac package and expand it into .browsers so the Edge suite can
// launch that app without a system-wide install.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { resetCountLedger } from "./count-ledger.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const browsersDir = path.join(root, ".browsers");
const marker = path.join(browsersDir, "edge-path.txt");
const installed = "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge";

function findEdgeBinary(dir) {
  const stack = [dir];
  while (stack.length) {
    const current = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) stack.push(full);
      if (entry.name === "Microsoft Edge" && entry.isFile()) return full;
    }
  }
  return null;
}

export default async function globalSetup() {
  fs.mkdirSync(browsersDir, { recursive: true });
  resetCountLedger();
  if (fs.existsSync(installed)) {
    fs.writeFileSync(marker, installed);
    return;
  }
  const existing = findEdgeBinary(browsersDir);
  if (existing) {
    fs.writeFileSync(marker, existing);
    return;
  }

  const response = await fetch("https://edgeupdates.microsoft.com/api/products?channel=stable&platform=MacOS");
  if (!response.ok) throw new Error("Could not look up the Edge download (" + response.status + ").");
  const products = await response.json();
  let pkgUrl = null;
  for (const product of products) {
    if (product.Product !== "Stable") continue;
    for (const release of product.Releases || []) {
      if (release.Platform !== "MacOS") continue;
      const pkg = (release.Artifacts || []).find((item) => item.ArtifactName === "pkg");
      if (pkg?.Location) pkgUrl = pkg.Location;
    }
  }
  if (!pkgUrl) throw new Error("Microsoft did not publish a Mac Edge package.");

  const pkgPath = path.join(browsersDir, "MicrosoftEdge.pkg");
  const expanded = path.join(browsersDir, "edge-expanded");
  const errorFile = path.join(browsersDir, "edge-error.txt");
  fs.rmSync(errorFile, { force: true });
  try {
    console.log("Downloading Microsoft Edge for the cross-browser tests…");
    const download = await fetch(pkgUrl);
    if (!download.ok) throw new Error("Edge download failed (" + download.status + ").");
    fs.writeFileSync(pkgPath, Buffer.from(await download.arrayBuffer()));
    fs.rmSync(expanded, { recursive: true, force: true });
    execFileSync("pkgutil", ["--expand-full", pkgPath, expanded], { stdio: "inherit" });
    const binary = findEdgeBinary(expanded);
    if (!binary) throw new Error("The Edge package did not contain the browser binary.");
    fs.writeFileSync(marker, binary);
  } catch (error) {
    fs.writeFileSync(errorFile, error.stack || String(error));
  }
}
