import { lazy, Suspense } from "react";
import { Navigate, Route, Routes } from "react-router";
import { RequireAuth } from "./auth/session";
import { PageLoader } from "./layout/PageLoader";
import { Shell } from "./layout/Shell";
import { AdminPage } from "./admin/AdminPage";
import { DevicesPage } from "./devices/DevicesPage";
import { HealthPage } from "./health/HealthPage";
import { ImportsPage } from "./imports/ImportsPage";
import { CollectionsPage } from "./collections/CollectionsPage";
import { LoginPage } from "./auth/LoginPage";
import { SetupPage } from "./auth/SetupPage";
import { TracksPage } from "./tracks/TracksPage";

// The map pulls in maplibre-gl (~1 MB); load it only when the map route is opened.
const MapPage = lazy(() => import("./map/MapPage").then((m) => ({ default: m.MapPage })));
// The processing editor brings the map, uPlot and the pipeline.
const ProcessingPage = lazy(() => import("./processing/ProcessingPage").then((m) => ({ default: m.ProcessingPage })));

const mapFallback = <PageLoader />;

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
          <Route path="/health-data" element={<HealthPage />} />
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
