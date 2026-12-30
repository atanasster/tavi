import { TASK_ORIGINS, TASK_SESSION_STATUSES, type TaskListFilters } from "@tavi/contracts";

/** Keyword search with explicit, validated status/origin prefixes. */
export function sessionFilters(search: string): TaskListFilters {
  const words: string[] = [];
  const status: NonNullable<TaskListFilters["status"]> = [];
  const origin: NonNullable<TaskListFilters["origin"]> = [];
  for (const token of search.trim().split(/\s+/).filter(Boolean)) {
    if (token.startsWith("status:")) {
      const value = token.slice(7);
      if (!(TASK_SESSION_STATUSES as readonly string[]).includes(value)) throw new Error(`Unknown status: ${value}`);
      status.push(value as (typeof status)[number]);
    } else if (token.startsWith("origin:")) {
      const value = token.slice(7);
      if (!(TASK_ORIGINS as readonly string[]).includes(value)) throw new Error(`Unknown origin: ${value}`);
      origin.push(value as (typeof origin)[number]);
    } else words.push(token);
  }
  return {
    ...(words.length ? { query: words.join(" ") } : {}),
    ...(status.length ? { status: [...new Set(status)] } : {}),
    ...(origin.length ? { origin: [...new Set(origin)] } : {}),
  };
}
