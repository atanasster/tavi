import type { BoardCable, DoorCable } from "@tavi/contracts";
import { errorMessage } from "@tavi/contracts/util";

import { openSerialLine, type SerialLine } from "../device/serial-line.js";
import { speakOnCable } from "./cable.js";
import type { LinkConnection } from "./connection.js";
import type { LinkTimes } from "./pulse.js";

/** How soon a port that is not there, or whose board was unplugged, is opened again. */
const REOPEN_MS = 2_000;

export interface DoorCablesOptions {
  /** Takes the board on this cable, each time it begins to say who it is. */
  readonly take: (connection: LinkConnection, cable: BoardCable) => void;
  readonly log: (line: string) => void;
  readonly open?: ((port: string, baud: number) => Promise<SerialLine>) | undefined;
  readonly times?: LinkTimes | undefined;
  readonly reopenMs?: number | undefined;
}

/** The ports of this computer that boards are plugged into. */
export interface DoorCables {
  /** Reads these ports and no others: one that is read already goes on undisturbed, whichever board it is said to be now. */
  readonly follow: (cables: readonly DoorCable[]) => void;
}

export function openDoorCables({
  take,
  log,
  open = async (port, baud) => await openSerialLine(port, { baud }),
  times,
  reopenMs = REOPEN_MS,
}: DoorCablesOptions): DoorCables {
  const kept = new Map<string, { readonly stop: () => void; readonly name: (board: string | undefined) => void }>();

  /** Keeps one port open until it is told to stop. */
  const keep = (cable: DoorCable): { readonly stop: () => void; readonly name: (board: string | undefined) => void } => {
    const { port, baud } = cable;
    let { board } = cable;
    let stopped = false;
    let line: SerialLine | undefined;
    let timer: NodeJS.Timeout | undefined;
    /** What was last said of it: a board that stays unplugged is no news every two seconds. */
    let said = "";
    /** Whether the board said who it is since the port was opened, and whether it did the last time. */
    let spoke = false;
    let speaks = true;
    const say = (words: string): void => {
      if (words !== said) log(`door: ${port}: ${words}`);
      said = words;
    };
    const isOpen = (): void => say(`open, for ${board ?? "a board nobody has said yet what it is to be"}`);
    const later = (): void => {
      if (stopped) return;
      timer = setTimeout(() => void begin(), reopenMs);
      timer.unref();
    };
    const begin = async (): Promise<void> => {
      try {
        const opened = await open(port, baud);
        if (stopped) return opened.destroy();
        line = opened;
        spoke = false;
        // One that said nothing the last time is given up and opened again for as long as it does: no news each time.
        if (speaks) isOpen();
        opened.onClose(() => {
          line = undefined;
          speaks = spoke;
          if (!stopped)
            say(
              spoke
                ? "closed; it is opened again once its board is back"
                : "its board did not say who it is: is its sketch on it, and is the rate right? It is opened again meanwhile",
            );
          later();
        });
        const onHello = (): void => {
          spoke = true;
          isOpen();
        };
        speakOnCable({ port, line: opened, take: (connection) => take(connection, { port, baud }), onHello, times });
      } catch (error) {
        speaks = true;
        if (!stopped) say(`could not be opened: ${errorMessage(error)}`);
        later();
      }
    };
    void begin();
    return {
      stop: () => {
        stopped = true;
        clearTimeout(timer);
        line?.destroy();
      },
      name: (now) => {
        if (now === board) return;
        board = now;
        if (spoke && line !== undefined) isOpen();
      },
    };
  };

  const keyOf = ({ port, baud }: DoorCable): string => `${port} ${String(baud)}`;
  return {
    follow: (cables) => {
      const wanted = new Map(cables.map((cable) => [keyOf(cable), cable]));
      // First those that go: a port may be read at another rate now.
      for (const [key, { stop }] of [...kept]) {
        if (wanted.has(key)) continue;
        stop();
        kept.delete(key);
      }
      for (const [key, cable] of wanted) {
        const open = kept.get(key);
        if (open === undefined) kept.set(key, keep(cable));
        else open.name(cable.board);
      }
    },
  };
}
