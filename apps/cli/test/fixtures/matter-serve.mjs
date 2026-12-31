// usage: node matter-serve.mjs matter serve --offline --data-dir <folder>: what `tavi matter serve` runs, without the rest of Tavi
import { join } from "node:path";

import { runMatterServer } from "../../../../packages/matter/src/server.ts";

await runMatterServer({ folder: join(process.argv.at(-1), "matter"), isOffline: true });
