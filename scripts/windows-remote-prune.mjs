// Runs on the Windows mirror after scripts/windows-remote.sh unpacks a sync: deletes the files the previous
// sync sent and this one did not (so a file deleted or renamed on the Mac goes here too), then keeps the new
// manifest for the next sync. Build output and node_modules were never in a manifest, so they stay.
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";

const dir = ".windows-remote";
const read = (path) => (existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : []);
const next = new Set(read(`${dir}/manifest.new`));
let removed = 0;
for (const file of read(`${dir}/manifest`)) {
  if (!next.has(file)) {
    rmSync(file, { force: true });
    removed += 1;
  }
}
renameSync(`${dir}/manifest.new`, `${dir}/manifest`);
if (removed > 0) console.log(`removed ${removed} file(s) deleted since the last sync`);
