/** One of those the table is about, and what each may do: a column that is not in `ticks` is not theirs to have. */
export interface TickRow<Column extends string> {
  readonly key: string;
  readonly name: string;
  /** What tells it from another of nearly the same name. */
  readonly more?: string | undefined;
  readonly ticks: Partial<Readonly<Record<Column, Tick>>>;
}

interface Tick {
  readonly on: boolean;
  /** It is always so. */
  readonly fixed?: boolean;
  /** What it means for this one, where that is not quite what the column says. */
  readonly label?: string;
}

/**
 * Who may do what: a row for each of them and a column for each thing. Where there is no room for the columns (a phone,
 * a panel beside a chat) each row stands as a list of its own, with the column's words beside each tick.
 */
export function TickTable<Column extends string>({
  label,
  who,
  columns,
  rows,
  busy,
  onTick,
}: {
  readonly label: string;
  /** What the first column holds. */
  readonly who: string;
  readonly columns: readonly { readonly key: Column; readonly label: string }[];
  readonly rows: readonly TickRow<Column>[];
  readonly busy: boolean;
  readonly onTick: (row: string, column: Column, on: boolean) => void;
}) {
  return (
    <div className="tick-table">
      <table aria-label={label} aria-busy={busy}>
        <thead>
          <tr>
            <th scope="col">{who}</th>
            {columns.map((column) => (
              <th key={column.key} scope="col">
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key}>
              <th scope="row">
                {row.name}
                {row.more === undefined ? null : <span className="muted"> · {row.more}</span>}
              </th>
              {columns.map((column) => {
                const tick = row.ticks[column.key];
                const words = tick?.label ?? column.label;
                return tick === undefined ? (
                  <td key={column.key} className="tick-none" />
                ) : (
                  <td key={column.key}>
                    <label>
                      <input
                        type="checkbox"
                        aria-label={`${row.name}: ${words}`}
                        checked={tick.on}
                        disabled={tick.fixed === true}
                        onChange={({ target }) => {
                          // Not disabled while the last one is saved, which would take the keyboard away from it.
                          if (!busy) onTick(row.key, column.key, target.checked);
                        }}
                      />
                      <span className="tick-words" aria-hidden="true">
                        {words}
                      </span>
                    </label>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
