import { AsyncCheckpointSaver } from "@tavi/agent-host/checkpoint";
import { errorMessage } from "@tavi/contracts/util";
import { DEFAULT_WORKSPACE_ID, HOUSEHOLD_PRINCIPAL_ID, isLocalConnectionId } from "@tavi/contracts";
import { AccessPolicy, SkillService } from "@tavi/runtime";
import { deviceHolders } from "../features/device/holder.js";
import { accountHolders, accountsAreOn, peopleAtHome } from "../features/hub/mode.js";
import { workspacePrincipals } from "../features/memory/vectors.js";
import type { BrowserContext } from "./browser.js";

/** Skills, the access policy and the people each workspace serves, and the checkpoint saver. */
export async function composeAccess(composed: BrowserContext) {
  const { devices, late, logger, memoryProfile, options, persistencePort, store } = composed;
  const skills = new SkillService(persistencePort);
  const access = new AccessPolicy(options.workspaces);
  late.access = access;
  /** As it was last read: whom a device answers as is asked at every step, and is no I/O. */
  let accountsOn = false;
  let atHome = await peopleAtHome(store, persistencePort.repositories.people);
  const holders = deviceHolders(
    devices,
    () => ({
      mainPerson: access.resolveWorkspace(DEFAULT_WORKSPACE_ID)?.principalId ?? options.workspaces[0]?.principalId ?? "operator",
      accountsOn,
      isHere: (principalId) => access.actsIn(DEFAULT_WORKSPACE_ID, principalId),
    }),
    (deviceId, error) =>
      logger.warn("not all that follows a device took up whom it answers as", { device: deviceId, error: errorMessage(error) }),
    memoryProfile.deviceProfile,
  );
  /** The workspaces whose memory the vectors serve: each one's principal and its people. */
  const vectorWorkspaces = () =>
    options.workspaces.map((workspace) => ({
      workspaceId: workspace.workspaceId,
      principalId: workspace.principalId,
      principalIds: workspacePrincipals(workspace.principalId, access.peopleOf(workspace.workspaceId)),
    }));
  /**
   * The people of each workspace, as Settings → People binds them and as their
   * accounts make them: each acts with the workspace's grant under a principal
   * of their own. Read at start, before each admission from a channel, and
   * after every change made through the owner.
   */
  let peopleRead: Promise<void> = Promise.resolve();
  /** Tells the routine worker of a change in who is allowed: set once routines are first configured. */
  const peopleChanged: { current: () => Promise<void> } = { current: async () => undefined };
  /** The people the routine worker was last configured with, per workspace: what a change is measured against. */
  const workerPeople = new Map<string, string>();
  const peopleKey = (workspaceId: string): string => [...access.peopleOf(workspaceId)].sort().join("\u0000");
  /** Whether the household has a reminder yet to come: one goes on when the last device that was everybody's is a person's. */
  const householdReminded = async (): Promise<boolean> => {
    const { reminders } = await persistencePort.repositories.reminders.list({
      workspaceId: DEFAULT_WORKSPACE_ID,
      principalId: HOUSEHOLD_PRINCIPAL_ID,
      statuses: ["active", "paused"],
      limit: 1,
    });
    return reminders.length > 0;
  };
  const refreshPeople = (workspaceIds: readonly string[] = options.workspaces.map((grant) => grant.workspaceId)): Promise<void> => {
    // One read at a time, so an older read never lands after a newer one.
    const read = peopleRead
      .catch(() => undefined)
      .then(async () => {
        accountsOn = access.resolveWorkspace(DEFAULT_WORKSPACE_ID) !== undefined && (await accountsAreOn(store));
        atHome = await peopleAtHome(store, persistencePort.repositories.people);
        for (const workspaceId of workspaceIds) {
          const bindings = await persistencePort.repositories.messagingIdentityBindings.list(workspaceId);
          // The app's own connection binds whoever's task it opens, the task's own principal: never a grant of its own.
          const people = [
            ...bindings.filter((binding) => !isLocalConnectionId(binding.connectionId)).map((binding) => binding.principalId),
            ...(await accountHolders(store, persistencePort.repositories.people, workspaceId)),
          ];
          access.setPeople(workspaceId, people);
          // Looked after as a person is, once a device answers as it, and for as long as it is reminded of anything: a home
          // without either has nobody more than before.
          if (workspaceId === DEFAULT_WORKSPACE_ID && (holders.anyHousehold() || (await householdReminded())))
            access.setPeople(workspaceId, [...people, HOUSEHOLD_PRINCIPAL_ID]);
        }
        // Their routines run with bindings of their own, and stop once they are not allowed. Measured against what the
        // worker last took, so a configuration that failed is tried again on the next read rather than lost; and its
        // failure is logged, never the failure of the read (an allow or revoke that did happen).
        if (options.workspaces.some((grant) => workerPeople.get(grant.workspaceId) !== peopleKey(grant.workspaceId))) {
          await peopleChanged.current().catch((error: unknown) =>
            logger.warn("the routine worker could not take the change in Settings → People; it is tried again on the next change", {
              error: errorMessage(error),
            }),
          );
        }
      });
    peopleRead = read;
    return read.then(() => holders.settle());
  };
  await refreshPeople();
  devices.onChange(async () => {
    if (holders.anyHousehold() === access.peopleOf(DEFAULT_WORKSPACE_ID).includes(HOUSEHOLD_PRINCIPAL_ID)) holders.settle();
    else await refreshPeople([DEFAULT_WORKSPACE_ID]);
  });

  // Checkpoints per channel (docs/ASYNC-PERSISTENCE.md): TAVI_CHECKPOINT_BLOBS, else on with the device profile only.
  const checkpointSaver = new AsyncCheckpointSaver(store.checkpoints, undefined, { channelBlobs: memoryProfile.checkpointBlobs });
  return {
    access,
    atHome: () => atHome,
    checkpointSaver,
    holders,
    peopleChanged,
    peopleKey,
    refreshPeople,
    skills,
    vectorWorkspaces,
    workerPeople,
  };
}

export type AccessContext = BrowserContext & Awaited<ReturnType<typeof composeAccess>>;
