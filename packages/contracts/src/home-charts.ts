import { z } from "zod";

import { sinceDeviceProtocol } from "./device-since.js";
import { HOME_HISTORY_STEP_S } from "./home-history.js";
import { OTHERS_SINCE, homeDigits, HomeNameSchema, homeRead, homeReads, HomeToldKindSchema } from "./home-sensors.js";

/**
 * The chart that a person opens on a screen of a home's reading that is remembered (`tavi sensor history`). Its numbers are as
 * they are drawn (`homeRead`), and `null` where nobody knows.
 */

/** A day by the ten minutes; the days that are kept, today the last of them; and a usual week by the hour, from Monday. */
export const HOME_CHART_STEPS = 144;
export const HOME_CHART_DAYS = 30;
export const HOME_CHART_HOURS = 7 * 24;
/** The ten minutes that the last 24 hours begin with, those of `now` being their last: both in milliseconds since 1970. */
export const lastDayFrom = (now: number): number =>
  (Math.floor(now / (HOME_HISTORY_STEP_S * 1_000)) + 1 - HOME_CHART_STEPS) * HOME_HISTORY_STEP_S * 1_000;
/** A chart of one reading. A part that is not there is one of which nothing is known. */
export const HomeChartSchema = z.object({
  /** Of another kind of reading: its numbers have so many digits after the point, or stand for so many tens where it is under nothing. */
  digits: sinceDeviceProtocol(OTHERS_SINCE, homeDigits.optional()),
  /** The last 24 hours, or the day that was asked for from midnight to midnight, by the clock on the wall. */
  day: homeReads(HOME_CHART_STEPS).optional(),
  /** Of each day its lowest, its highest and its average. */
  past: z
    .array(z.tuple([homeRead, homeRead, homeRead]).nullable())
    .length(HOME_CHART_DAYS)
    .optional(),
  hours: homeReads(HOME_CHART_HOURS).optional(),
});
export type HomeChart = z.infer<typeof HomeChartSchema>;

/** Which chart: a room's reading, and the day that many days ago, or for 0 the last 24 hours. */
export const HOME_CHART_ASK = {
  room: HomeNameSchema,
  reading: HomeToldKindSchema,
  ago: z
    .number()
    .int()
    .min(0)
    .max(HOME_CHART_DAYS - 1),
} as const;
export type HomeChartAsk = z.infer<z.ZodObject<typeof HOME_CHART_ASK>>;
