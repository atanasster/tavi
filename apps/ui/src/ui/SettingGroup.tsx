import { useId, type ReactNode } from "react";

/** Settings that belong together: a title, a line about them where one is needed, and their rows on one card. */
export function SettingGroup({
  title,
  about,
  list = false,
  children,
}: {
  readonly title: string;
  readonly about?: ReactNode;
  /** Its rows are what a person has there, not settings: a search finds the group by its title. */
  readonly list?: boolean;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section className={list ? "setting-group setting-list" : "setting-group"} aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {about === undefined ? null : <p className="setting-help">{about}</p>}
      <div className="setting-rows">{children}</div>
    </section>
  );
}

/** A group folded away under its title and how many rows it holds: what is there to look up, not to change. */
export function SettingFold({
  title,
  about,
  count,
  open = false,
  children,
}: {
  readonly title: string;
  readonly about?: ReactNode;
  readonly count: number;
  /** Open from the start: something in it is pointed at. */
  readonly open?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <details className="setting-group setting-list setting-fold" open={open}>
      <summary>
        <h2>{title}</h2>
        <span className="setting-value">{count}</span>
      </summary>
      {about === undefined ? null : <p className="setting-help">{about}</p>}
      <div className="setting-rows">{children}</div>
    </details>
  );
}
