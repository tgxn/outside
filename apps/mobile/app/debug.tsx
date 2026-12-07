// Tracker debug log + upload history, read from the native FixStore.
import { useCallback, useEffect, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { SegmentedButtons, Text } from "react-native-paper";
import { Tracker, type TrackerEvent, type UploadLogEntry } from "../modules/outside-tracker";
import { formatTime } from "../src/format";

export default function DebugScreen() {
  const [tab, setTab] = useState<"events" | "uploads">("events");
  const [events, setEvents] = useState<TrackerEvent[]>([]);
  const [uploads, setUploads] = useState<UploadLogEntry[]>([]);

  const load = useCallback(async () => {
    setEvents(await Tracker.getEvents(300));
    setUploads(await Tracker.getUploads(100));
  }, []);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 3000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ padding: 12 }}>
        <SegmentedButtons
          value={tab}
          onValueChange={(v) => setTab(v as "events" | "uploads")}
          buttons={[
            { value: "events", label: "Events" },
            { value: "uploads", label: "Uploads" },
          ]}
        />
      </View>
      {tab === "events" ? (
        <FlatList
          data={events}
          keyExtractor={(e, i) => `${e.ts}-${i}`}
          renderItem={({ item }) => (
            <Text style={[styles.line, item.level === "error" && styles.error]}>
              {formatTime(item.ts)} [{item.tag}] {item.msg}
            </Text>
          )}
        />
      ) : (
        <FlatList
          data={uploads}
          keyExtractor={(u, i) => `${u.startedAt}-${i}`}
          renderItem={({ item }) => (
            <Text style={styles.line}>
              {formatTime(item.startedAt)} · {item.count} pts · {item.httpStatus ?? "–"} · {item.result}
            </Text>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  line: { fontFamily: "monospace", fontSize: 12, paddingHorizontal: 12, paddingVertical: 3 },
  error: { color: "#e03131" },
});
