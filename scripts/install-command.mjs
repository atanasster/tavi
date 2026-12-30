/**
 * The two lines that install Tavi. The release's notes take them from here, and `tests/install-command.test.ts` holds
 * every page and the installers' own comments to them, so a reader meets one command everywhere.
 */
const latest = "https://github.com/atanasster/tavi/releases/latest/download";

export const INSTALL_POSIX = `curl -fsSL ${latest}/install.sh | sh`;
export const INSTALL_WINDOWS = `irm ${latest}/install.ps1 | iex`;
