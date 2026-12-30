import { useEffect, useRef, useState, type RefObject } from "react";

/** Whether a name is a field now. Its menu's `button` is away meanwhile, and has focus again once the keyboard ended it. */
export function useRenaming(button: RefObject<HTMLButtonElement | null>) {
  const [renaming, setRenaming] = useState(false);
  const refocus = useRef(false);
  useEffect(() => {
    if (!renaming && refocus.current) button.current?.focus();
    refocus.current = false;
  }, [renaming, button]);
  return {
    renaming,
    start: () => setRenaming(true),
    done: (byKeys: boolean) => {
      refocus.current = byKeys;
      setRenaming(false);
    },
  };
}
