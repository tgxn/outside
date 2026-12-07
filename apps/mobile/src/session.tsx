import { ApiClient } from "@outside/shared";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { Tracker, type TrackerCredentials } from "../modules/outside-tracker";

/** Credentials live in the native module (encrypted); JS keeps a copy in memory for API calls. */
interface SessionValue {
  creds: TrackerCredentials | null;
  api: ApiClient | null;
  loading: boolean;
  refresh: () => Promise<void>;
}

const SessionContext = createContext<SessionValue | null>(null);

export function apiFor(creds: TrackerCredentials): ApiClient {
  return new ApiClient({ baseUrl: creds.server, token: () => creds.token });
}

export function SessionProvider({ children }: { children: ReactNode }) {
  const [creds, setCreds] = useState<TrackerCredentials | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    setCreds(await Tracker.getCredentials());
    setLoading(false);
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const value = useMemo<SessionValue>(
    () => ({ creds, api: creds ? apiFor(creds) : null, loading, refresh }),
    [creds, loading, refresh],
  );
  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionValue {
  const v = useContext(SessionContext);
  if (!v) throw new Error("useSession outside SessionProvider");
  return v;
}

/** For screens that are only reachable when paired. */
export function usePaired(): { creds: TrackerCredentials; api: ApiClient } {
  const { creds, api } = useSession();
  if (!creds || !api) throw new Error("Not paired");
  return { creds, api };
}

/** "outside.example.int" → "https://outside.example.int"; strips trailing slashes. */
export function normaliseServer(input: string): string {
  const s = input.trim().replace(/\/+$/, "");
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}
