import { createFixtureMessagingConnectorDefinition, type FixtureMessagingConnectorInstance } from "@tavi/test-support/messaging";

import type { TaviRuntime } from "../../src/runtime/types.js";

/** Where approval links lead. */
export const MAIL_BASE = "https://mail.example.test/tavi";

/** A model's turn that asks to remember something. */
export const PROPOSE_MEMORY = {
  toolCall: { id: "c1", name: "memory.propose", input: { kind: "fact", body: "the sky is blue" } },
} as const;

/** An open mailbox `mail` that accepts whatever is sent; answers the connector's instances, as they are made. */
export async function openMail(runtime: TaviRuntime): Promise<readonly FixtureMessagingConnectorInstance[]> {
  const instances: FixtureMessagingConnectorInstance[] = [];
  runtime.messaging.registerConnector({
    ...createFixtureMessagingConnectorDefinition({
      sendOutcome: () => ({
        status: "accepted",
        retryable: false,
        parts: [{ index: 0, status: "accepted", providerMessageId: "<m-1@mail>" }],
      }),
      onInstanceCreated: (instance) => instances.push(instance),
    }),
    destinationFromInbound: (replyTo) => ({ to: replyTo.externalSenderId }),
  });
  await runtime.messaging.openConnection({
    connection: {
      connectionId: "mail",
      providerId: "fixture",
      accountIdentity: "tavi@mail.example.test",
      workspaceId: "default",
      configRevision: 1,
      enabled: true,
    },
    config: {},
  });
  return instances;
}
