import { manifestOf } from "@tavi/test-support";
import { homeWith, programOf } from "./device-calls.js";

export const SPEAKS = { rateHz: 16_000, duplex: "half" };

/** A chat in the hall whose model has the desk, a device of one board, do what `next` says; its person approved `manifest` of that board. */
export async function movingHome(next: () => object, manifest: object, motionController?: (directory: string) => string) {
  const made = await homeWith(
    "hall",
    "Hall",
    manifestOf({ device: { model: "ear" }, capabilities: { speaks: SPEAKS } }),
    next,
    undefined,
    motionController,
  );
  await made.adds("desk", "Desk", manifest, "pi");
  const desk = await programOf(made.directory, "desk");
  let sent = 0;
  const tells = async (payload: object) => await desk.client.request("device", payload as never, `tell-${String((sent += 1))}`);
  const told = () => JSON.stringify(made.requests.at(-1));
  return { ...made, desk, tells, told };
}
