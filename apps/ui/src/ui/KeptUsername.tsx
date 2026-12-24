/** A form's person, for a password manager alone: it keeps the password by the name beside it. */
export function KeptUsername({ name }: { readonly name: string }) {
  return (
    <input className="visually-hidden" name="username" value={name} autoComplete="username" readOnly tabIndex={-1} aria-hidden="true" />
  );
}
