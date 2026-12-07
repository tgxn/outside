import { Badge, Group, NumberInput, Paper, Select, Stack, Switch, Text, TextInput, Tooltip } from "@mantine/core";
import {
  PRESETS_INFO,
  type PresetId,
  presetStages,
  type ResolvedConfig,
  STAGE_INFO,
  type StageId,
} from "@outside/pipeline";

interface Props {
  config: ResolvedConfig;
  onChange: (next: ResolvedConfig) => void;
}

/** Preset picker plus every stage's toggle and params. Values that differ from the preset are marked. */
export function StagePanel({ config, onChange }: Props) {
  const base = presetStages(config.preset);
  const setParam = (id: StageId, key: string, value: unknown) => {
    const stage = config.stages[id];
    onChange({
      ...config,
      stages: { ...config.stages, [id]: { ...stage, params: { ...stage.params, [key]: value } } },
    });
  };
  const setEnabled = (id: StageId, enabled: boolean) =>
    onChange({ ...config, stages: { ...config.stages, [id]: { ...config.stages[id], enabled } } });

  return (
    <Stack gap="xs">
      <Select
        label="Preset"
        description="Starting values; your changes are kept on top"
        value={config.preset}
        data={PRESETS_INFO.map((p) => ({ value: p.id, label: p.label }))}
        onChange={(v) => v && onChange({ preset: v as PresetId, stages: presetStages(v as PresetId) })}
        allowDeselect={false}
      />
      <Text size="xs" c="dimmed">
        {PRESETS_INFO.find((p) => p.id === config.preset)?.description}
      </Text>
      {STAGE_INFO.map((info) => {
        const stage = config.stages[info.id];
        const params = stage.params as unknown as Record<string, unknown>;
        const baseParams = base[info.id].params as unknown as Record<string, unknown>;
        const changed =
          stage.enabled !== base[info.id].enabled ||
          info.params.some((p) => JSON.stringify(params[p.key]) !== JSON.stringify(baseParams[p.key]));
        return (
          <Paper key={info.id} withBorder p="xs">
            <Group justify="space-between" wrap="nowrap">
              <Tooltip label={info.description} multiline w={260} openDelay={300}>
                <Text fw={600} size="sm">
                  {info.label}
                </Text>
              </Tooltip>
              <Group gap={6} wrap="nowrap">
                {changed && (
                  <Badge size="xs" variant="light">
                    changed
                  </Badge>
                )}
                <Switch
                  size="xs"
                  checked={info.required || stage.enabled}
                  disabled={info.required}
                  onChange={(e) => setEnabled(info.id, e.currentTarget.checked)}
                />
              </Group>
            </Group>
            {(info.required || stage.enabled) && (
              <Stack gap={4} mt={6}>
                {info.params.map((p) => {
                  const differs = JSON.stringify(params[p.key]) !== JSON.stringify(baseParams[p.key]);
                  const label = (
                    <Text span size="xs" fw={differs ? 700 : 400}>
                      {p.label}
                      {p.unit ? ` (${p.unit})` : ""}
                    </Text>
                  );
                  if (p.kind === "boolean") {
                    return (
                      <Switch
                        key={p.key}
                        size="xs"
                        label={label}
                        checked={Boolean(params[p.key])}
                        onChange={(e) => setParam(info.id, p.key, e.currentTarget.checked)}
                      />
                    );
                  }
                  if (p.kind === "text") {
                    return (
                      <TextInput
                        key={p.key}
                        size="xs"
                        label={label}
                        value={String(params[p.key] ?? "")}
                        onChange={(e) => setParam(info.id, p.key, e.currentTarget.value.trim())}
                      />
                    );
                  }
                  return (
                    <NumberInput
                      key={p.key}
                      size="xs"
                      label={label}
                      value={Number(params[p.key])}
                      min={p.min}
                      max={p.max}
                      step={p.step}
                      decimalScale={p.step !== undefined && p.step < 1 ? 2 : 0}
                      onChange={(v) => typeof v === "number" && Number.isFinite(v) && setParam(info.id, p.key, v)}
                    />
                  );
                })}
              </Stack>
            )}
          </Paper>
        );
      })}
    </Stack>
  );
}
