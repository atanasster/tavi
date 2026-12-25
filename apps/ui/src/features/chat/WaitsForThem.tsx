import { useT } from "../../lib/i18n.js";
import { CallLine } from "./ApprovalParts.js";
import type { CanvasRun } from "./store/types.js";

/**
 * What a turn of a shared chat waits for when somebody else sent it: what Tavi asked, for the reader to see, and whose
 * it is to answer. The owner takes the answer from them alone, so nothing here can be pressed.
 */
export function WaitsForThem({ run, name }: { readonly run: CanvasRun; readonly name: string }) {
  const t = useT();
  const { pending, review, waiting } = run.run;
  const calls = pending.flatMap((round) => round.requests);
  return (
    <section className="round waits-for-them" aria-label={t("share.waits.badge", { name })}>
      {calls.length === 0 ? null : (
        <>
          <p>{t("share.waits.approval", { count: calls.length })}</p>
          <ul className="list-reset">
            {calls.map((request) => (
              <li key={request.callId}>
                <CallLine request={request} grouped={false} />
              </li>
            ))}
          </ul>
        </>
      )}
      {waiting?.question === undefined ? null : <p>{waiting.question}</p>}
      {waiting?.handoff === undefined ? null : <p>{waiting.handoff.instructions ?? t("share.waits.handoff")}</p>}
      {waiting?.connect === undefined ? null : <p>{t("share.waits.connect")}</p>}
      {review === undefined ? null : <p>{t("share.waits.review", { count: review.requests.length })}</p>}
      <p className="waits-for-them-who">
        <span className="badge">{t("share.waits.badge", { name })}</span>
        <span className="muted">{t("share.waits.who", { name })}</span>
      </p>
    </section>
  );
}
