import { Center, Loader } from "@mantine/core";
import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router";
import { RequireAuth } from "./auth";
import { Shell } from "./layout/Shell";
import { AdminPage } from "./routes/AdminPage";
import { DevicesPage } from "./routes/DevicesPage";
import { ImportsPage } from "./routes/ImportsPage";
import { CollectionsPage } from "./routes/CollectionsPage";
import { LoginPage } from "./routes/LoginPage";
import { SetupPage } from "./routes/SetupPage";
import { TracksPage } from "./routes/TracksPage";

// The map pulls in maplibre-gl (~1 MB); load it only when the map route is opened.
const MapPage = lazy(() => import("./routes/MapPage").then((m) => ({ default: m.MapPage })));
// The processing editor brings the map, uPlot and the pipeline.
const ProcessingPage = lazy(() => import("./routes/ProcessingPage").then((m) => ({ default: m.ProcessingPage })));

const mapFallback = (
  <Center h="100%">
    <Loader />
  </Center>
);

export function App() {
  return (
    <Routes>
      <Route path="/setup" element={<SetupPage />} />
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth />}>
        <Route element={<Shell />}>
          <Route
            path="/map"
            element={
              <Suspense fallback={mapFallback}>
                <MapPage />
              </Suspense>
            }
          />
          <Route path="/tracks" element={<TracksPage />} />
          <Route
            path="/tracks/:id/processing"
            element={
              <Suspense fallback={mapFallback}>
                <ProcessingPage />
              </Suspense>
            }
          />
          <Route path="/devices" element={<DevicesPage />} />
          <Route path="/imports" element={<ImportsPage />} />
          <Route path="/collections" element={<CollectionsPage />} />
          {/* Places and the library became collections (docs/adr/0018-tracks-and-collections.md). */}
          <Route path="/places" element={<Navigate to="/collections" replace />} />
          <Route path="/library" element={<Navigate to="/collections" replace />} />
          <Route path="/admin" element={<AdminPage />} />
        </Route>
      </Route>
      <Route path="*" element={<Navigate to="/map" replace />} />
    </Routes>
  );
}
