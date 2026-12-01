// One readable line for any value a rejected `ctx.methods[...]` call throws.
// The host rejects with `{ error: { code, message, details } }`; other shapes
// are an Error, `{ code, message }` or a plain string.

interface ErrorBody {
  code?: unknown;
  message?: unknown;
}

/** The `{ code, message }` part of a rejected value, also inside the host's `error` envelope. */
function methodErrorBody(error: unknown): ErrorBody | null {
  if (!error || typeof error !== "object") return null;
  const inner = (error as { error?: unknown }).error;
  return inner && typeof inner === "object" ? (inner as ErrorBody) : (error as ErrorBody);
}

/** `code: message`, the message alone, or the JSON of an unknown shape. Never "[object Object]". */
export function methodErrorText(error: unknown): string {
  if (typeof error === "string") return error;
  const body = methodErrorBody(error);
  const message = typeof body?.message === "string" ? body.message : "";
  const code = typeof body?.code === "string" ? body.code : "";
  if (message) return code && !message.includes(code) ? `${code}: ${message}` : message;
  if (code) return code;
  if (error instanceof Error) return error.name;
  try {
    return JSON.stringify(error) ?? String(error);
  } catch {
    return "Unknown error";
  }
}
