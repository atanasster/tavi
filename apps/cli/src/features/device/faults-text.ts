import type { FaultLevel, HardwareFaults } from "@tavi/contracts";

import { manifestWords } from "./manifest-text.js";

const FAULT_LEVEL_WORDS = {
  info: "nobody is told of a new one",
  warn: "your heartbeat tells you of a new one",
  critical: "a new one is critical: your heartbeat looks at once, within its hours",
} as const satisfies Record<FaultLevel, string>;

const said = (codes: readonly string[], more: boolean): string => {
  if (codes.length === 0) return more ? "some, which it did not name" : "none";
  return `${codes.join(", ")}${more ? ", and more that it did not send" : ""}`;
};

/** The faults a device says it has, list by list. */
export const faultLines = ({ device: { id, keepsSaid, keepsFaults }, lists }: HardwareFaults): readonly string[] => {
  const several = new Set(lists.map(({ board }) => board)).size > 1;
  return [
    `${id}:`,
    ...lists.flatMap(({ board, id: list, title, level, made, read }) => [
      `  ${several && board !== null ? `${board}/` : ""}${list}, "${manifestWords(title)}": ${FAULT_LEVEL_WORDS[level]}${made === undefined ? "" : `; its maker says ${made}`}`,
      ...(read.length === 0 ? ["    not read yet: what it has is not known"] : []),
      ...read.flatMap(({ from, at, more, faults }) => {
        const there = faults.filter(({ goneSince }) => goneSince === null);
        const back = (times: number): string => (times === 0 ? "" : `, came back ${String(times)} ${times === 1 ? "time" : "times"}`);
        return [
          `    ${from === null ? "" : `${from}: `}${said(
            there.map(({ code }) => code),
            more === true,
          )}, as read at ${at}`,
          ...there.map(({ code, firstSeen, timesBack }) => `      ${code} since ${firstSeen}${back(timesBack)}`),
          ...faults.flatMap(({ code, firstSeen, goneSince }) =>
            goneSince === null ? [] : [`      ${code} is gone: there from ${firstSeen}, and no more at ${goneSince}`],
          ),
        ];
      }),
    ]),
    keepsSaid
      ? `  one that is gone is kept for ${keepsFaults === "month" ? "30 days" : "a year"}: tavi device faults ${id} --keep ${keepsFaults === "month" ? "year" : "month"}`
      : `  nothing of them is kept once tavi serve stops: tavi device away ${id} --keep on`,
    "  The times show when it was in use.",
  ];
};
