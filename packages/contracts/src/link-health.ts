import { z } from "zod";

const u32 = z.number().int().min(0).max(0xffff_ffff);

/** What a board says of itself every ten seconds (`health`), each figure where it has one. */
export const LINK_HEALTH = {
  /** Seconds. */
  uptime: u32.optional(),
  rssi: z.number().int().min(-127).max(0).optional(),
  heapFree: u32.optional(),
  tempC: z.number().min(-40).max(125).optional(),
  batteryPct: z.number().int().min(0).max(100).optional(),
  charging: z.boolean().optional(),
  batteryMv: z.number().int().min(0).max(60_000).optional(),
};
