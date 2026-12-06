/**
 * `target` with its `name` member replaced by `value`; every other member is the target's own. Methods are bound to the
 * target itself, so a class with private fields still works through the wrapper.
 */
export function withMember<T extends object, K extends keyof T>(target: T, name: K, value: T[K]): T {
  return new Proxy(target, {
    get(inner, property) {
      if (property === name) return value;
      const member: unknown = Reflect.get(inner, property, inner);
      return typeof member === "function" ? (member as (...args: unknown[]) => unknown).bind(inner) : member;
    },
  });
}
