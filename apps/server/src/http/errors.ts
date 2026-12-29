import type { ApiErrorBody } from "@outside/shared";
import type { ErrorRequestHandler } from "express";
import { AppError, badRequest, fromPgError, tooLarge } from "../lib/errors";

/** Maps every error to { error: { code, message, details } } (docs/06-api.md#conventions). */
export const errorHandler: ErrorRequestHandler = (err: unknown, req, res, _next) => {
  let e: AppError;
  const { type, status } = (err ?? {}) as { type?: string; status?: number };
  if (err instanceof AppError) e = err;
  else if (type === "entity.too.large") e = tooLarge("Request body too large");
  else if (type === "entity.parse.failed") e = badRequest("Malformed JSON body");
  // Express's own refusals: a compressed body (415), a malformed path (400), …
  else if (typeof status === "number" && status >= 400 && status < 500)
    e = new AppError(status, "validation_failed", status === 415 ? "Unsupported request encoding" : "Invalid request");
  else e = fromPgError(err) ?? new AppError(500, "internal", "Internal server error");

  if (e.status >= 500) req.log.error({ err }, "request failed");
  else if (e.status !== 401) req.log.debug({ code: e.code, message: e.message }, "request rejected");

  if (res.headersSent) return;
  const body: ApiErrorBody = { error: { code: e.code, message: e.message, details: e.details } };
  res.status(e.status).json(body);
};
