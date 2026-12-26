import { ApiError, type User } from "@outside/shared";
import { useQuery } from "@tanstack/react-query";
import { Navigate, Outlet, useLocation } from "react-router";
import { api, qk } from "../api";
import { PageLoader } from "../layout/PageLoader";

export function useSetupStatus() {
  return useQuery({ queryKey: qk.setup, queryFn: () => api.auth.setupStatus(), staleTime: Infinity });
}

function useMe() {
  return useQuery({ queryKey: qk.me, queryFn: () => api.auth.me(), staleTime: 5 * 60_000 });
}

/** Current user; only call below <RequireAuth>. */
export function useUser(): User {
  const { data } = useMe();
  if (!data) throw new Error("useUser() used outside <RequireAuth>");
  return data.user;
}

/** What your shares show unless one has its own choice (docs/adr/0023-read-only-shares.md). */
export const useShareDefaults = (): string[] => useMe().data?.shareFields ?? [];

/** Gate: first-run setup → /setup; no session → /login; otherwise render children. */
export function RequireAuth() {
  const location = useLocation();
  const setup = useSetupStatus();
  const me = useMe();

  if (setup.isPending) return <PageLoader />;
  if (setup.data?.needed) return <Navigate to="/setup" replace />;
  if (me.isPending) return <PageLoader />;
  if (me.error) {
    if (me.error instanceof ApiError && (me.error.status === 401 || me.error.status === 403)) {
      return <Navigate to="/login" replace state={{ from: location.pathname }} />;
    }
    throw me.error;
  }
  return <Outlet />;
}
