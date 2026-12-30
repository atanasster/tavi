import { useRef, useState } from "react";

/** With no answer for so long, what is asked again and again is not known: a question may hang, or wait for a connection, much longer before it fails. */
const SILENT_MS = 12_000;

/** Whether what a page asks for on a beat has stopped being answered: `answered` at each answer, `look` before each question. */
export function useSilence(): { readonly isSilent: boolean; readonly answered: () => void; readonly look: () => void } {
  const answeredAt = useRef(0);
  const [isSilent, setSilent] = useState(false);
  return {
    isSilent,
    answered: () => {
      answeredAt.current = Date.now();
      setSilent(false);
    },
    look: () => setSilent(Date.now() - answeredAt.current > SILENT_MS),
  };
}
