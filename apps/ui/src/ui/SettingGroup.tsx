import { useId, type ReactNode } from "react";

/** Settings that belong together: a title, a line about them where one is needed, and their rows on one card. */
export function SettingGroup({
  title,
  about,
  children,
}: {
  readonly title: string;
  readonly about?: ReactNode;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <section className="setting-group" aria-labelledby={id}>
      <h2 id={id}>{title}</h2>
      {about === undefined ? null : <p className="setting-help">{about}</p>}
      <div className="setting-rows">{children}</div>
    </section>
  );
}
