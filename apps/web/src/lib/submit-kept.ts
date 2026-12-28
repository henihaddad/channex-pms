import { startTransition, type FormEvent } from "react";

/**
 * Sends a form to its action and leaves it as it stands. React empties a form once its action has
 * answered, and with it the boxes and lists whose state the page holds: what was refused for one
 * wrong number would come back with half of it gone.
 */
export const submitKept =
  (action: (fd: FormData) => void) =>
  (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget, (e.nativeEvent as SubmitEvent).submitter);
    startTransition(() => action(fd));
  };
