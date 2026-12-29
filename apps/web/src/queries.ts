// Queries several pages share, and the refreshes that go with them.
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api, qk } from "./api";

export const useTracks = () => useQuery({ queryKey: qk.tracks, queryFn: () => api.tracks.list() });

export const useDevices = () => useQuery({ queryKey: qk.devices, queryFn: () => api.devices.list() });

/** After a track or device changes: both lists (a phone's track shows its device, and the other way round). */
export function useInvalidateTracks() {
  const queryClient = useQueryClient();
  return () =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: qk.tracks }),
      queryClient.invalidateQueries({ queryKey: qk.devices }),
    ]);
}

/** Collections and folders, with counts. */
export const useCollections = () => useQuery({ queryKey: qk.collections, queryFn: () => api.collections.list() });

/** After any edit to collections or what's in them: lists, counts, and the map's GeoJSON. */
export function useInvalidateCollections() {
  const queryClient = useQueryClient();
  return () => queryClient.invalidateQueries({ queryKey: qk.collections });
}
