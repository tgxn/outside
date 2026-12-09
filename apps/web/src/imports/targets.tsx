// Where an import source goes: a new track, an existing one, or nowhere.
import { Group, Select, TextInput } from "@mantine/core";
import type { AnalysisSource, RunSection, SourceTarget, Track } from "@outside/shared";

export type Mode = "new" | "existing" | "skip";
export interface TargetState {
  mode: Mode;
  name: string;
  trackId: string | null;
}

export function toTarget(t: TargetState, sourceType: AnalysisSource["suggestedSourceType"]): SourceTarget {
  if (t.mode === "skip") return { kind: "skip" };
  if (t.mode === "existing" && t.trackId) return { kind: "existing", trackId: t.trackId };
  return { kind: "new", name: t.name.trim() || "Imported track", sourceType };
}

/** Where records without a device go: an existing track, or nowhere (never a new track, ADR 0016). */
export function toFallback(t: TargetState): NonNullable<RunSection["defaultTarget"]> {
  return t.mode === "existing" && t.trackId ? { kind: "existing", trackId: t.trackId } : { kind: "skip" };
}

export function TargetPicker({
  value,
  onChange,
  tracks,
  allowNew = true,
}: {
  value: TargetState;
  onChange: (t: TargetState) => void;
  tracks: Track[];
  /** False for records without a device: they never get a track of their own (ADR 0016). */
  allowNew?: boolean;
}) {
  return (
    <Group gap="xs" wrap="nowrap">
      <Select
        w={130}
        size="xs"
        allowDeselect={false}
        data={[
          ...(allowNew ? [{ value: "new", label: "New track" }] : []),
          { value: "existing", label: "Existing track", disabled: tracks.length === 0 },
          { value: "skip", label: "Skip" },
        ]}
        value={value.mode}
        onChange={(m) =>
          onChange({ ...value, mode: (m as Mode) ?? "new", trackId: value.trackId ?? tracks[0]?.id ?? null })
        }
      />
      {value.mode === "new" && (
        <TextInput
          size="xs"
          w={200}
          value={value.name}
          onChange={(e) => onChange({ ...value, name: e.currentTarget.value })}
          aria-label="New track name"
        />
      )}
      {value.mode === "existing" && (
        <Select
          size="xs"
          w={200}
          allowDeselect={false}
          data={tracks.map((t) => ({ value: t.id, label: t.name }))}
          value={value.trackId}
          onChange={(id) => onChange({ ...value, trackId: id })}
          searchable
        />
      )}
    </Group>
  );
}
