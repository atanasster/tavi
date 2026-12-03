/**
 * A random id of 128 bits, as 32 hex digits: `crypto.getRandomValues`, which a page served over plain HTTP on the
 * network (`tavi device ui --listen`) has too, where `crypto.randomUUID` is missing (it needs a secure context).
 */
export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}
