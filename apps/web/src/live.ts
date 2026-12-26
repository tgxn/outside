import type { ListResponse, LivePosition } from "@outside/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { api, qk } from "./api";

/**
 * Subscribe to /live/stream (SSE). New positions update the live markers directly and
 * invalidate the affected track's point queries so a viewed day refreshes as points arrive. The server
 * ends the stream when what you may see of a shared track changes, so reconnecting refetches that.
 */
export function useLiveStream(): void {
  const queryClient = useQueryClient();

  useEffect(() => {
    const es = new EventSource(api.live.streamUrl(), { withCredentials: true });
    let pending: number | undefined;
    const dirtyTracks = new Set<string>();

    let opened = false;
    es.addEventListener("open", () => {
      if (opened) {
        for (const queryKey of [qk.tracks, qk.live, qk.allPoints, qk.allSegments, qk.pointDetails])
          void queryClient.invalidateQueries({ queryKey });
      }
      opened = true;
    });

    es.addEventListener("position", (e) => {
      const pos = JSON.parse((e as MessageEvent<string>).data) as LivePosition;
      queryClient.setQueryData<ListResponse<LivePosition>>(qk.live, (prev) => ({
        items: [...(prev?.items ?? []).filter((p) => p.trackId !== pos.trackId), pos],
      }));
      // Batch refetches: a phone flushing its queue sends many batches in quick succession.
      dirtyTracks.add(pos.trackId);
      window.clearTimeout(pending);
      pending = window.setTimeout(() => {
        for (const id of dirtyTracks) void queryClient.invalidateQueries({ queryKey: qk.points(id) });
        dirtyTracks.clear();
        void queryClient.invalidateQueries({ queryKey: qk.tracks });
      }, 1500);
    });

    // Import status/progress (only this user's imports reach this stream).
    es.addEventListener("import", () => {
      void queryClient.invalidateQueries({ queryKey: qk.imports });
    });

    return () => {
      window.clearTimeout(pending);
      es.close();
    };
  }, [queryClient]);
}
