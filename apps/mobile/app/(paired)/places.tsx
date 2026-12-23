// Notes & Places panel, sliding in from the right over the map (docs/07-mobile-app.md#app-structure): offline-first
// lists with sync state.
import { router } from "expo-router";
import { useMemo, useState } from "react";
import { FlatList, RefreshControl, StyleSheet, View } from "react-native";
import { Appbar, FAB, List, SegmentedButtons, Snackbar, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Tracker } from "../../modules/outside-tracker";
import { listNotes, listPlaces, type SyncState, useDataVersion } from "../../src/content";
import { formatDateTime } from "../../src/format";
import { syncNow } from "../../src/sync";

const SYNC_ICON: Record<SyncState, string> = {
  synced: "cloud-check-outline",
  pending: "cloud-upload-outline",
  conflict: "alert-circle-outline",
};

export default function PlacesScreen() {
  const insets = useSafeAreaInsets();
  // Room at the end of a list for the + button, above the navigation bar.
  const listEnd = { paddingBottom: insets.bottom + 88 };
  const [tab, setTab] = useState<"notes" | "places">("notes");
  const [refreshing, setRefreshing] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const version = useDataVersion();
  const notes = useMemo(() => listNotes(), [version]); // eslint-disable-line react-hooks/exhaustive-deps
  const places = useMemo(() => listPlaces(), [version]); // eslint-disable-line react-hooks/exhaustive-deps

  async function refresh() {
    setRefreshing(true);
    try {
      const r = await syncNow();
      setMessage(`Synced · ${r.pushed} sent, ${r.pulled} received${r.conflicts ? `, ${r.conflicts} rejected` : ""}`);
    } catch {
      setMessage("Offline: changes are saved on this phone and will sync later");
    } finally {
      setRefreshing(false);
    }
  }

  async function addHere() {
    const s = await Tracker.getStatus();
    if (!s.lastFix) {
      setMessage("No location yet. Long-press on the map to place it instead");
      return;
    }
    router.push({
      pathname: "/edit",
      params: { kind: tab === "notes" ? "note" : "place", lon: String(s.lastFix.lon), lat: String(s.lastFix.lat) },
    });
  }

  return (
    <View style={{ flex: 1 }}>
      <Appbar.Header>
        {/* On the map's side of the panel. */}
        <Appbar.Action icon="close" accessibilityLabel="Close" onPress={() => router.back()} />
        <Appbar.Content title="Notes & places" />
      </Appbar.Header>
      <View style={styles.header}>
        <SegmentedButtons
          value={tab}
          onValueChange={(v) => setTab(v as "notes" | "places")}
          buttons={[
            { value: "notes", label: `Notes (${notes.length})` },
            { value: "places", label: `Places (${places.length})` },
          ]}
        />
      </View>
      {tab === "notes" ? (
        <FlatList
          data={notes}
          keyExtractor={(n) => n.id}
          contentContainerStyle={listEnd}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          ListEmptyComponent={<Text style={styles.empty}>No notes yet. Tap + to note something here.</Text>}
          renderItem={({ item }) => (
            <List.Item
              title={item.title ?? item.body?.split("\n")[0] ?? "Untitled note"}
              description={`${formatDateTime(item.ts)}${item.syncError ? ` · ${item.syncError}` : ""}`}
              onPress={() => router.push({ pathname: "/edit", params: { kind: "note", id: item.id } })}
              right={(p) => <List.Icon {...p} icon={SYNC_ICON[item.syncState]} />}
            />
          )}
        />
      ) : (
        <FlatList
          data={places}
          keyExtractor={(p) => p.id}
          contentContainerStyle={listEnd}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
          ListEmptyComponent={<Text style={styles.empty}>No places yet. Tap + to save where you are.</Text>}
          renderItem={({ item }) => (
            <List.Item
              title={item.name}
              description={`${item.radiusM ? `${Math.round(item.radiusM)} m radius` : "area"}${item.notes ? ` · ${item.notes}` : ""}`}
              onPress={() => router.push({ pathname: "/edit", params: { kind: "place", id: item.id } })}
              right={(p) => <List.Icon {...p} icon={SYNC_ICON[item.syncState]} />}
            />
          )}
        />
      )}
      <FAB icon="plus" style={[styles.fab, { bottom: 24 + insets.bottom }]} onPress={() => void addHere()} />
      <Snackbar visible={message !== null} onDismiss={() => setMessage(null)} duration={3500}>
        {message ?? ""}
      </Snackbar>
    </View>
  );
}

const styles = StyleSheet.create({
  header: { paddingHorizontal: 12, paddingBottom: 12 },
  empty: { padding: 24, opacity: 0.6, textAlign: "center" },
  fab: { position: "absolute", right: 16 },
});
