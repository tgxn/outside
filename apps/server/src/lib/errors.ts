import type { ApiErrorCode } from "@outside/shared";

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, "validation_failed", message, details);
export const unauthorized = (message = "Not authenticated") => new AppError(401, "unauthorized", message);
export const forbidden = (message = "Not allowed") => new AppError(403, "forbidden", message);
export const notFound = (what = "Resource") => new AppError(404, "not_found", `${what} not found`);
export const conflict = (message: string, details?: unknown) => new AppError(409, "conflict", message, details);
export const tooLarge = (message: string) => new AppError(413, "payload_too_large", message);

interface PgLikeError {
  code?: string;
  constraint?: string;
  detail?: string;
}

/** Map a Postgres constraint error (possibly wrapped by Drizzle) to an AppError, or null. */
export function fromPgError(err: unknown): AppError | null {
  const e = ((err as { cause?: unknown })?.cause ?? err) as PgLikeError;
  switch (e?.code) {
    case "23505":
      return conflict("Already exists", { constraint: e.constraint });
    case "23503":
      return conflict("Referenced by or references another record", { constraint: e.constraint });
    case "23514":
    case "23502":
    case "22P02":
      return badRequest("Invalid value", { constraint: e.constraint });
    default:
      return null;
  }
}
