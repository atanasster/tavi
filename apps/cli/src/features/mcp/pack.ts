import { keyedError, type TaviError } from "@tavi/contracts";

import { optionalImport, packInstalled } from "../../shared/optional-import.js";

/**
 * The `mcp` pack: the third-party packages Tavi's MCP client stands on, optional peers of the CLI an install may
 * leave out. The SDK is loaded when the first server (or flight search) connects, AJV with the first MCP tool's
 * schemas, undici with the first remote request; nothing at the owner's start.
 */
export const MCP_PACK = "mcp";
export const MCP_SDK = "@modelcontextprotocol/client";
export const MCP_PACKAGES = [MCP_SDK, "ajv", "undici"] as const;

/** Whether every package of the `mcp` pack is installed beside this build; nothing is imported to answer. */
export function mcpInstalled(installed: (packageName: string) => boolean = packInstalled): boolean {
  return MCP_PACKAGES.every((name) => installed(name));
}

/** The refusal of anything that needs an MCP client while the `mcp` pack is not installed, with how to add it. */
export function mcpNotInstalled(): TaviError {
  return keyedError("UNAVAILABLE", "error.plugin.mcpNotInstalled");
}

/** Tavi's MCP client (its chunk imports the SDK statically); refused with the install hint without the pack. */
export async function loadMcpClient(): Promise<typeof import("./client.js")> {
  const client = await optionalImport<typeof import("./client.js")>("./client.js", MCP_SDK, () => import("./client.js"));
  if (client === undefined) throw mcpNotInstalled();
  return client;
}

/** The MCP SDK itself (its OAuth helpers); refused with the install hint without the pack. */
export async function loadMcpSdk(): Promise<typeof import("@modelcontextprotocol/client")> {
  const sdk = await optionalImport<typeof import("@modelcontextprotocol/client")>(
    MCP_SDK,
    MCP_SDK,
    () => import("@modelcontextprotocol/client"),
  );
  if (sdk === undefined) throw mcpNotInstalled();
  return sdk;
}

/** An MCP tool's schema forms and checks (its chunk imports AJV statically); refused with the install hint without it. */
export async function loadMcpSchemas(): Promise<typeof import("./schemas.js")> {
  const schemas = await optionalImport<typeof import("./schemas.js")>("./schemas.js", "ajv", () => import("./schemas.js"));
  if (schemas === undefined) throw mcpNotInstalled();
  return schemas;
}

/** undici, which pins each remote MCP request to the address the guard checked; refused with the install hint without it. */
export async function loadUndici(): Promise<typeof import("undici")> {
  const undici = await optionalImport<typeof import("undici")>("undici", "undici", () => import("undici"));
  if (undici === undefined) throw mcpNotInstalled();
  return undici;
}
