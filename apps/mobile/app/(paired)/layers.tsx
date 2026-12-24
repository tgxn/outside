// Map layers panel, sliding in from the right over the map (docs/07-mobile-app.md#app-structure): the collections
// whose places and notes the map shows (My places and lists of favourites until you pick others; src/mapCollections.ts).
import { ScrollView, StyleSheet, View } from "react-native";
import { Button, Checkbox, List, Text } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { shownColor } from "../../src/lib/mapMarkers";
import { pickCollections, useMapCollections } from "../../src/mapCollections";
import { SidePanel } from "../../src/sidePanel";

export default function LayersScreen() {
  const insets = useSafeAreaInsets();
  const { collections, shown } = useMapCollections();

  return (
    <SidePanel title="Map layers" actions={<Button onPress={() => pickCollections(null)}>Defaults</Button>}>
      <ScrollView contentContainerStyle={{ paddingBottom: insets.bottom + 16 }}>
        <List.Subheader>Collections</List.Subheader>
        {collections.length === 0 && (
          <Text style={styles.empty}>No collections yet: they're made on the web and sync here.</Text>
        )}
        {collections.map((c) => {
          const on = shown.some((s) => s.id === c.id);
          const toggle = () =>
            pickCollections(
              on ? shown.filter((s) => s.id !== c.id).map((s) => s.id) : [...shown.map((s) => s.id), c.id],
            );
          return (
            <List.Item
              key={c.id}
              title={c.name}
              description={c.folderName ?? undefined}
              onPress={toggle}
              left={() => (
                <View
                  style={[styles.swatch, { backgroundColor: on ? shownColor(c, shown) : (c.color ?? "#adb5bd") }]}
                />
              )}
              right={() => <Checkbox.Android status={on ? "checked" : "unchecked"} onPress={toggle} />}
            />
          );
        })}
      </ScrollView>
    </SidePanel>
  );
}

const styles = StyleSheet.create({
  empty: { padding: 24, opacity: 0.6, textAlign: "center" },
  swatch: { width: 14, height: 14, borderRadius: 7, alignSelf: "center", marginLeft: 16 },
});
