import { confirmDesktopAction } from "./confirm-action";

/** Prefix of the backend error returned for an unconfirmed change through a symbolic link. */
export const SYMLINK_CONFIRMATION_REQUIRED = "symlink-confirmation-required";

export function isSymlinkConfirmationError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.startsWith(SYMLINK_CONFIRMATION_REQUIRED);
}

type Confirm = (message: string) => Promise<boolean>;

const defaultConfirm: Confirm = (message) => confirmDesktopAction(message, {
  title: "Change through a symbolic link?", okLabel: "Continue",
});

/**
 * Run a change without symlink permission first. When the backend reports that
 * it crosses a symbolic link, ask once and retry with permission. Declining
 * resolves to `null` and leaves the files untouched.
 */
export async function withSymlinkConfirmation<T>(
  run: (allowSymlinks: boolean) => Promise<T>,
  confirm: Confirm = defaultConfirm,
): Promise<T | null> {
  try {
    return await run(false);
  } catch (error) {
    if (!isSymlinkConfirmationError(error)) throw error;
    const confirmed = await confirm(
      "This change goes through a symbolic link and may modify files outside this folder, possibly outside the project.\n\nContinue?",
    );
    return confirmed ? run(true) : null;
  }
}
