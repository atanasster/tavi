/** The looks an avatar takes (`avatar-0` …): a person keeps theirs, since it follows from the name. */
const LOOKS = 4;

/** A person as a disc with their initial. The name is said beside it, or by what holds it. */
export function Avatar({ name, large = false }: { readonly name: string; readonly large?: boolean }) {
  const letters = [...name.trim()];
  const look = letters.reduce((sum, letter) => sum + (letter.codePointAt(0) ?? 0), 0) % LOOKS;
  return (
    <span className={`avatar avatar-${String(look)}${large ? " avatar-lg" : ""}`} aria-hidden="true">
      {(letters[0] ?? "").toLocaleUpperCase()}
    </span>
  );
}
