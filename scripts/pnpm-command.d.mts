/** `[command, leadingArgs]` to spawn pnpm with, no shell. */
export type PnpmCommand = [string, string[]];

export function pnpmCommand(entry: string | undefined): PnpmCommand | undefined;
export function startingPnpm(execpath?: string): PnpmCommand | undefined;
export function pnpmOnPath(path?: string): PnpmCommand;
