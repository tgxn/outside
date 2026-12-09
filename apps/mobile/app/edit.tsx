// Create/edit a note or place. Saved locally first; synced in the background.
import { DEFAULT_PLACE_RADIUS_M } from "@outside/shared";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, ScrollView, StyleSheet } from "react-native";
import { Appbar, HelperText, TextInput } from "react-native-paper";
import { SafeAreaView } from "react-native-safe-area-context";
import { deleteNote, deletePlace, getNote, getPlace, saveNote, savePlace } from "../src/content";

export default function EditScreen() {
  const params = useLocalSearchParams<{ kind: "note" | "place"; id?: string; lon?: string; lat?: string }>();
  const isNote = params.kind !== "place";
  const existingNote = isNote && params.id ? getNote(params.id) : null;
  const existingPlace = !isNote && params.id ? getPlace(params.id) : null;
  const lon = existingNote?.lon ?? existingPlace?.lon ?? Number(params.lon);
  const lat = existingNote?.lat ?? existingPlace?.lat ?? Number(params.lat);

  const [title, setTitle] = useState(existingNote?.title ?? existingPlace?.name ?? "");
  const [body, setBody] = useState(existingNote?.body ?? existingPlace?.notes ?? "");
  const [radius, setRadius] = useState(String(Math.round(existingPlace?.radiusM ?? DEFAULT_PLACE_RADIUS_M)));
  const valid =
    Number.isFinite(lon) &&
    Number.isFinite(lat) &&
    (isNote ? Boolean(title.trim() || body.trim()) : Boolean(title.trim()));

  function save() {
    if (isNote) {
      saveNote({ id: existingNote?.id, ts: existingNote?.ts, lon, lat, title, body });
    } else {
      const r = Number(radius);
      savePlace({
        id: existingPlace?.id,
        name: title,
        notes: body,
        lon,
        lat,
        radiusM: Number.isFinite(r) && r > 0 ? r : DEFAULT_PLACE_RADIUS_M,
      });
    }
    router.back();
  }

  function remove() {
    Alert.alert(
      `Delete this ${isNote ? "note" : "place"}?`,
      "It's removed from all your devices after the next sync.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            if (existingNote) deleteNote(existingNote.id);
            if (existingPlace) deletePlace(existingPlace.id);
            router.back();
          },
        },
      ],
    );
  }

  return (
    <SafeAreaView style={{ flex: 1 }} edges={["top", "bottom"]}>
      <Appbar.Header>
        <Appbar.BackAction onPress={() => router.back()} />
        <Appbar.Content title={`${params.id ? "Edit" : "New"} ${isNote ? "note" : "place"}`} />
        {params.id && <Appbar.Action icon="delete-outline" onPress={remove} />}
        <Appbar.Action icon="check" disabled={!valid} onPress={save} />
      </Appbar.Header>
      <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
        <HelperText type="info">
          {Number.isFinite(lat) ? `${lat.toFixed(5)}, ${lon.toFixed(5)}` : "No location"}
        </HelperText>
        <TextInput label={isNote ? "Title" : "Name"} value={title} onChangeText={setTitle} autoFocus={!params.id} />
        <TextInput
          label={isNote ? "Note" : "Notes"}
          value={body}
          onChangeText={setBody}
          multiline
          style={{ minHeight: isNote ? 180 : 100 }}
        />
        {!isNote && <TextInput label="Radius (m)" keyboardType="numeric" value={radius} onChangeText={setRadius} />}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({ body: { padding: 16, gap: 12 } });
