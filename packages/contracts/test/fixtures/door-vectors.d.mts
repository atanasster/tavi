import type { DOOR_SERVICE, DoorSaid, SERVER_NAME_MAX_BYTES, doorRecord } from "@tavi/contracts";

export function doorRecordVectors(contracts: {
  readonly DOOR_SERVICE: typeof DOOR_SERVICE;
  readonly SERVER_NAME_MAX_BYTES: typeof SERVER_NAME_MAX_BYTES;
  readonly doorRecord: typeof doorRecord;
}): {
  readonly service: string;
  readonly nameMaxBytes: number;
  readonly written: readonly { readonly said: DoorSaid; readonly record: readonly string[] }[];
  /** Each string of a record in hex. */
  readonly read: readonly { readonly name: string; readonly server: string; readonly record: readonly string[]; readonly said: DoorSaid }[];
};
