import { keyedError } from "@tavi/contracts";

import { BUILD_ID } from "../../build-id.js";
import { defaultStepSystem, userScopeRunner, type StepSystem } from "../onboard/steps.js";
import { keptBy, runBeside } from "./beside.js";

/** Has the Matter server run beside the owner; throws with why it does not. */
export async function turnMatterOn(
  dataDirectory: string,
  {
    system = defaultStepSystem(dataDirectory, userScopeRunner),
    build = BUILD_ID,
  }: { readonly system?: StepSystem; readonly build?: string } = {},
): Promise<void> {
  const unkept = await runBeside("matter", await keptBy(system), system, build);
  switch (unkept?.why) {
    case undefined:
      return;
    case "by-hand":
      throw keyedError("UNAVAILABLE", "error.home.matterByHand", { command: unkept.command });
    case "service":
      throw keyedError("UNAVAILABLE", "error.home.matterService", { path: unkept.path });
    case "failed":
      throw keyedError("UNAVAILABLE", "error.home.matterFailed", { said: unkept.said });
  }
}
