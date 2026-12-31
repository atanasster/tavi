import { z } from "zod";

import type { ThingSecret } from "@tavi/contracts";

import type { WritableCredentialStore } from "../credentials/store.js";

/** The home's Wi-Fi, once a person ticks that it is to be kept for the next light: with what the door keeps, and told to nobody. */
type Wifi = NonNullable<Extract<ThingSecret, { readonly code: string }>["wifi"]>;
export interface KeptWifi {
  get(): Promise<Wifi | undefined>;
  keep(wifi: Wifi): Promise<void>;
  forget(): Promise<void>;
}

const REF = "things-wifi";
const WifiSchema = z.object({ name: z.string(), password: z.string() });

export function createKeptWifi(secrets: () => WritableCredentialStore): KeptWifi {
  return {
    get: async () => {
      const text = await secrets().getSecret(REF);
      if (text === null || text === undefined) return undefined;
      const read = WifiSchema.safeParse(JSON.parse(text));
      return read.success ? read.data : undefined;
    },
    keep: async ({ name, password }) => await secrets().setSecret(REF, JSON.stringify({ name, password })),
    forget: async () => await secrets().deleteSecret(REF),
  };
}
