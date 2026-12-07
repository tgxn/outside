import type { DeviceRow, UserRow } from "../db/schema";
import type { AppError } from "../lib/errors";

export type AuthInfo =
  { kind: "session"; user: UserRow; tokenHash: string } | { kind: "device"; user: UserRow; device: DeviceRow };

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AuthInfo;
      /** Set when a credential was presented but rejected; guards rethrow it. */
      authError?: AppError;
    }
  }
}

export {};
