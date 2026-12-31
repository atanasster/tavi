// usage: node serve.mjs <folder>: Tavi's own server, that lets pretend things in and asks nothing of the internet
import { runMatterServer } from "../../src/server.ts";

await runMatterServer({ folder: process.argv[2], isOffline: true, takesPretend: true });
