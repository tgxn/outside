#!/usr/bin/env node
// Stamps a release version into the root package.json and every workspace's. The release workflow
// runs it with the version it was started with before building, so that's the only place a version
// is set; the committed files stay at 0.0.0-dev. The Android app takes its versionName from
// apps/mobile/package.json (app.config.ts). docs/14-deployment.md#releases
//
//   node scripts/set-version.mjs 0.2.0     # a leading v (v0.2.0) is fine too
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const SEMVER = /^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/;
const root = new URL("../", import.meta.url);

const version = (process.argv[2] ?? "").replace(/^v/, "");
if (!SEMVER.test(version)) {
  console.error(`Not a release version: "${process.argv[2] ?? ""}" (expected one like 0.2.0 or 0.2.0-rc.1)`);
  process.exit(1);
}

// The root plus each "dir/*" entry of its workspaces list.
const rootPkg = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
const files = ["package.json"];
for (const pattern of rootPkg.workspaces) {
  const dir = pattern.replace(/\/\*$/, "");
  for (const entry of readdirSync(new URL(`${dir}/`, root), { withFileTypes: true })) {
    if (entry.isDirectory()) files.push(`${dir}/${entry.name}/package.json`);
  }
}

for (const file of files) {
  const url = new URL(file, root);
  const pkg = JSON.parse(readFileSync(url, "utf8"));
  pkg.version = version;
  writeFileSync(url, `${JSON.stringify(pkg, null, 2)}\n`);
}
console.log(`Set version ${version} in ${files.length} package.json files.`);
