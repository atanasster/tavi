import { useEffect, useState } from "react";

import { DEFAULT_CABLE_BAUD, type HardwareListening, type HardwarePorts } from "@tavi/contracts";

import { useLoaded } from "../../hooks/use-loaded.js";
import { LIVE_POLL_MS, usePoll } from "../../hooks/use-poll.js";
import { useT } from "../../lib/i18n.js";
import { ask } from "../../lib/ipc.js";
import { Failure, Notice } from "../../ui/Parts.js";
import { RowAction } from "../../ui/RowAction.js";
import { useWorkspace } from "../shell/Workspace.js";
import type { AskHardware } from "./FindUnits.js";

/** A board that restarted as its port was opened says who it is within some seconds. */
const SPEAKS_MS = 15_000;

/**
 * The serial ports of Tavi's own computer that no board of the home is on, for the person to say which one Tavi may look at.
 * None is opened before that: it restarts many boards, and another program may be using one.
 */
export function PluggedPorts({
  askHardware,
  waiting,
  onFound,
}: {
  readonly askHardware: AskHardware;
  /** The ports of the boards that wait for the person. */
  readonly waiting: readonly string[];
  readonly onFound: (port: string) => void;
}) {
  const t = useT();
  const { client } = useWorkspace();
  const { data, reload } = useLoaded(() => ask<HardwarePorts>(client, "hardware", { action: "ports" }), [], { serial: true });
  // Plugged in while the dialog is open.
  usePoll(reload, LIVE_POLL_MS);
  /** The port that was looked at last; another one each time, so that a second look at it waits anew. */
  const [looked, setLooked] = useState<{ readonly port: string; readonly known: string }>();
  const port = looked?.port;
  const [silent, setSilent] = useState(false);
  const [problem, setProblem] = useState<string>();
  const found = looked !== undefined && waiting.includes(looked.known);
  useEffect(() => {
    if (found) onFound(looked.known);
  }, [found]);
  useEffect(() => {
    if (looked === undefined) return;
    const timer = setTimeout(() => setSilent(true), SPEAKS_MS);
    return () => clearTimeout(timer);
  }, [looked]);
  const look = async (next: string): Promise<void> => {
    setProblem(undefined);
    const listening = await askHardware<HardwareListening>({ action: "listen", cable: { port: next, baud: DEFAULT_CABLE_BAUD } });
    if (!listening.ok) return setProblem(listening.message);
    setSilent(false);
    // By the name that Tavi knows it by, which the board that waits there will have.
    setLooked({ port: next, known: listening.value.port });
  };
  const ports = data?.ports ?? [];
  if (ports.length === 0 && port === undefined) return null;
  return (
    <section aria-label={t("settings.hardware.find.ports")}>
      <h3>{t("settings.hardware.find.ports")}</h3>
      <p className="muted">{t("settings.hardware.find.portsAbout")}</p>
      <ul className="rows">
        {ports.map((one) => (
          <li key={one} className="row">
            <span className="credential-name">
              <strong>{one}</strong>
            </span>
            <span className="actions">
              <RowAction
                aria-label={t("settings.hardware.find.lookLabel", { port: one })}
                disabled={port === one && !silent}
                onClick={() => void look(one)}
              >
                {t("settings.hardware.find.look")}
              </RowAction>
            </span>
          </li>
        ))}
      </ul>
      <div role="status">
        {port === undefined ? null : silent ? (
          <Notice>{t("settings.hardware.find.silent", { port })}</Notice>
        ) : (
          <p className="muted">{t("settings.hardware.find.listening", { port })}</p>
        )}
      </div>
      <Failure message={problem} />
    </section>
  );
}
