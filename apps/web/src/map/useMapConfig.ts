import { DEFAULT_MAP_CONFIG, type MapConfig } from "@outside/map-styles";
import { useQuery } from "@tanstack/react-query";
import { api, qk } from "../api";

/** Tile/glyph endpoints from the server (env-configurable); OpenFreeMap/OSM defaults until loaded. */
export function useMapConfig(): MapConfig {
  const { data } = useQuery({
    queryKey: qk.mapConfig,
    queryFn: () => api.mapConfig<MapConfig>(),
    staleTime: Infinity,
  });
  return data ?? DEFAULT_MAP_CONFIG;
}
