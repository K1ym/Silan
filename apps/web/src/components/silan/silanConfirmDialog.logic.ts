interface ConfirmDialogSubmitOutcome {
  readonly ok: boolean;
  readonly error: string | null;
}

export async function runConfirmDialogAction(input: {
  readonly action: () => boolean | void | Promise<boolean | void>;
  readonly fallbackError: string;
  readonly formatError?: ((error: unknown) => string | null) | undefined;
}): Promise<ConfirmDialogSubmitOutcome> {
  try {
    const result = await input.action();
    if (result === false) {
      return { ok: false, error: input.fallbackError };
    }
    return { ok: true, error: null };
  } catch (error) {
    const formatted = input.formatError?.(error)?.trim();
    if (formatted) {
      return { ok: false, error: formatted };
    }
    if (error instanceof Error && error.message.trim().length > 0) {
      return { ok: false, error: error.message.trim() };
    }
    if (typeof error === "string" && error.trim().length > 0) {
      return { ok: false, error: error.trim() };
    }
    return { ok: false, error: input.fallbackError };
  }
}
