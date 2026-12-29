import { useRef, useState, type ReactNode } from "react";

import { ASKED } from "../../hooks/use-setting.js";
import type { Outcome } from "../../lib/ipc.js";
import { Confirm } from "../../ui/Confirm.js";

/** A change that the owner makes only after a yes. */
interface Question<Yes> {
  /** Which change it is about: no other one takes the yes. */
  readonly change: string;
  readonly title: string;
  /** What the owner says it means: what would be sent, and to whom. */
  readonly message: string;
  /** What the button that says yes does. */
  readonly action: string;
  /** What the yes accepts: the change asks for it back with `given`. */
  readonly yes: Yes;
  /** Makes the change again, once the reader said yes. */
  readonly again: () => void;
}

/**
 * Asks before a setting's change that the owner refused until its reader has read what it means. The refused save
 * returns `ask(…)`, so its row goes back to the value from before; on a yes the change is made `again`, and takes the
 * yes with `given(change)`. It holds for that one change: any other that is made first is asked about by itself.
 */
export function useAskFirst<Yes>(): {
  readonly ask: (question: Question<Yes>) => Outcome<never>;
  readonly given: (change: string) => Yes | undefined;
  readonly dialog: ReactNode;
} {
  const yes = useRef<Pick<Question<Yes>, "change" | "yes">>(undefined);
  const [question, setQuestion] = useState<Question<Yes>>();
  return {
    ask: (asked) => {
      setQuestion(asked);
      return ASKED;
    },
    given: (change) => {
      const held = yes.current;
      yes.current = undefined;
      return held?.change === change ? held.yes : undefined;
    },
    dialog:
      question === undefined ? null : (
        <Confirm
          title={question.title}
          message={question.message}
          action={question.action}
          grave={false}
          onConfirm={async () => {
            yes.current = question;
            question.again();
          }}
          onClose={() => setQuestion(undefined)}
        />
      ),
  };
}
