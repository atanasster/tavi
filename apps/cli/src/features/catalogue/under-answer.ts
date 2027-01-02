import { CONTROLS_SHOWN_MAX, thingsShown, TOOL_SHOWS_KEY, type InvocationContext, type Shown } from "@tavi/contracts";

/**
 * What a model is told of what stands under its answer. A page and a terminal put what an answer was about under it, each
 * thing as it is now; a model that does not know so writes all of it out again above. It is told only where that is known
 * to be true: what a device says aloud, what goes to a messenger, what a schedule or the home itself began and what a
 * worker hands to the model that asked it have nothing under them.
 */

type Marked = { readonly [TOOL_SHOWS_KEY]?: readonly Shown[] };

/** Under what a result says it of. */
export const UNDER_ANSWER_KEY = "underYourAnswer";

/**
 * Whether whoever asked reads the answer where what it was about stands under it: a turn that a person typed on a page or
 * in a terminal of the owner's own, and that no other model reads in their place.
 */
export const readsUnderAnswer = (
  {
    frontEnd,
    memoryScopeRestricted,
    heldChannel,
    heldConnectionId,
    scheduleDelivery,
  }: Pick<InvocationContext, "frontEnd" | "memoryScopeRestricted" | "heldChannel" | "heldConnectionId" | "scheduleDelivery">,
  deviceId: string | undefined,
): boolean =>
  frontEnd !== undefined &&
  // A worker's answer is read by the model that asked it, which needs the figures themselves.
  memoryScopeRestricted !== true &&
  deviceId === undefined &&
  heldChannel === undefined &&
  heldConnectionId === undefined &&
  scheduleDelivery === undefined;

/** Whether a reading's last 24 hours are drawn where the answer is read: a page draws them, and a terminal prints words alone. */
export const drawsDayUnderAnswer = ({ frontEnd }: Pick<InvocationContext, "frontEnd">): boolean => frontEnd === "web";

/**
 * `marked` with the line that says what the person sees of it; as it is where they see nothing of it. `drawsDay`: a
 * reading's day is drawn there, and not only said.
 */
export function toldUnderAnswer<T extends Marked>(
  marked: T,
  isRead: boolean,
  drawsDay = false,
): T & { readonly [UNDER_ANSWER_KEY]?: string } {
  const shown = marked[TOOL_SHOWS_KEY] ?? [];
  if (!isRead || shown.length === 0) return marked;
  // So many things stand under one answer, whatever number of calls told of them: more than that are surely not all there.
  const which =
    thingsShown(shown) > CONTROLS_SHOWN_MAX
      ? `The person sees up to ${String(CONTROLS_SHOWN_MAX)} of what this answer told of under it, each as it is now, and is told where the rest is.`
      : "The person sees these under your answer, each as it is now.";
  const sets = shown.some(({ ref }) => ref.sort === "set") ? " What can be set there has its control." : "";
  // Said as what the model may lean on: told only that something is "drawn there", one wrote that it cannot draw a chart.
  // The period is named, as what is drawn is the last 24 hours whatever time the answer told of, and that a shorter
  // time is in it: asked for the last hour, one wrote that it had no chart of that. Where none is drawn that is said, or
  // a person in a terminal would be told of a chart that is not there.
  const days = !shown.some(({ day }) => day === true)
    ? ""
    : drawsDay
      ? " The last 24 hours of each reading that the home keeps, or as much of them as it has kept, are drawn there as a chart, and a shorter time that they asked about, such as the last hour, is in it: where they asked for a chart of any time, say that the last 24 hours are under your answer, here in this chat and in no other app or page, and never that you cannot draw or give one."
      : " No chart is drawn here: the web page draws a reading's last 24 hours.";
  return {
    ...marked,
    [UNDER_ANSWER_KEY]: `${which}${sets}${days} Answer what they asked in a sentence or two, and do not list it all again.`,
  };
}
