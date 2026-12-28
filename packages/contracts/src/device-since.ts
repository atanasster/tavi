import type { z } from "zod";

/**
 * What a `device.sock` protocol version after 9 added to the schemas, by the version: an answer kind, an answer's or a
 * payload's field. The export writes it as `x-tavi-since` beside the node; the owner sends such an answer only to a
 * connection at that version or later, and refuses such a payload field from one below it.
 */
export const DEVICE_PROTOCOL_SINCE = new WeakMap<z.ZodType, number>();
export const sinceDeviceProtocol = <Schema extends z.ZodType>(version: number, schema: Schema): Schema => {
  DEVICE_PROTOCOL_SINCE.set(schema, version);
  return schema;
};
