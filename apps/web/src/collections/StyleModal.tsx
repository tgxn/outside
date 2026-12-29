// Styling (docs/adr/0018-tracks-and-collections.md): a collection's default style, or the own style of
// some of its points, lines and areas. Anything an item doesn't set follows its collection.
import { Button, ColorInput, Group, Modal, Slider, Stack, Switch, Text } from "@mantine/core";
import { type Collection, type ItemStyle, type MarkerIcon, TRACK_COLORS } from "@outside/shared";
import { useMutation } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api, notifyError } from "../api";
import { IconPicker } from "./IconPicker";
import { DEFAULT_ITEM_STYLE } from "@outside/map-styles";
import { NEUTRAL_GREY } from "../lib/colors";
import { useInvalidateCollections } from "../queries";

export type StyleTarget =
  | {
      kind: "collection";
      collection: Collection;
      /** The colour it's drawn in now (an automatic one when it has none), for previews. */
      color?: string;
    }
  | {
      kind: "items";
      title: string;
      places?: string[];
      notes?: string[];
      features?: string[];
      /** The items' current own style (the first one's, for several). */
      style: ItemStyle | null;
      /** Their collection, for showing what "follow" means. */
      collection?: Collection | null;
    };

export function StyleModal({ target, onClose }: { target: StyleTarget; onClose: () => void }) {
  return target.kind === "collection" ? (
    <CollectionStyleModal collection={target.collection} drawn={target.color} onClose={onClose} />
  ) : (
    <ItemStyleModal target={target} onClose={onClose} />
  );
}

function SliderRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Stack gap={4}>
      <Text size="sm" fw={500}>
        {label}
      </Text>
      {children}
    </Stack>
  );
}

const sizeLabel = (v: number) => `${v.toFixed(1)}×`;
const pctLabel = (v: number) => `${Math.round(v * 100)}%`;

/** A collection's defaults: colour and marker (shared with phones), size, opacity and line width. */
function CollectionStyleModal({
  collection,
  drawn,
  onClose,
}: {
  collection: Collection;
  drawn?: string;
  onClose: () => void;
}) {
  const invalidate = useInvalidateCollections();
  const [color, setColor] = useState(collection.color ?? "");
  const [icon, setIcon] = useState<MarkerIcon>(collection.icon ?? "dot");
  const [size, setSize] = useState(collection.style?.size ?? DEFAULT_ITEM_STYLE.size);
  const [opacity, setOpacity] = useState(collection.style?.opacity ?? DEFAULT_ITEM_STYLE.opacity);
  const [width, setWidth] = useState(collection.style?.width ?? DEFAULT_ITEM_STYLE.width);
  const save = useMutation({
    mutationFn: () => {
      const style: ItemStyle = {
        ...(size !== DEFAULT_ITEM_STYLE.size ? { size } : {}),
        ...(opacity !== DEFAULT_ITEM_STYLE.opacity ? { opacity } : {}),
        ...(width !== DEFAULT_ITEM_STYLE.width ? { width } : {}),
      };
      return api.collections.update(collection.id, {
        color: color || null,
        icon: icon === "dot" ? null : icon,
        style: Object.keys(style).length ? style : null,
      });
    },
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
    onError: (err) => notifyError(err),
  });
  return (
    <Modal opened onClose={onClose} title={`Style “${collection.name}”`}>
      <Stack>
        <Text size="xs" c="dimmed">
          The default for everything in this collection. A place, note, line or area can still have its own.
        </Text>
        <ColorInput
          label="Colour"
          placeholder="Default"
          value={color}
          onChange={setColor}
          swatches={[...TRACK_COLORS]}
          format="hex"
        />
        <SliderRow label="Marker">
          <IconPicker value={icon} onChange={(v) => setIcon(v ?? "dot")} color={color || drawn || NEUTRAL_GREY} />
        </SliderRow>
        <SliderRow label="Marker size">
          <Slider min={0.5} max={2.5} step={0.1} value={size} onChange={setSize} label={sizeLabel} />
        </SliderRow>
        <SliderRow label="Line width">
          <Slider min={1} max={10} step={0.5} value={width} onChange={setWidth} label={(v) => `${v}px`} />
        </SliderRow>
        <SliderRow label="Opacity">
          <Slider min={0.1} max={1} step={0.05} value={opacity} onChange={setOpacity} label={pctLabel} />
        </SliderRow>
        <Group justify="flex-end">
          <Button variant="default" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} loading={save.isPending}>
            Save
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}

/** One "own value or follow the collection" setting. */
function Own({
  label,
  own,
  onOwn,
  follows,
  children,
}: {
  label: string;
  own: boolean;
  onOwn: (v: boolean) => void;
  follows: string;
  children: ReactNode;
}) {
  return (
    <Stack gap={4}>
      <Group justify="space-between" wrap="nowrap">
        <Text size="sm" fw={500}>
          {label}
        </Text>
        <Switch size="xs" label="Own" checked={own} onChange={(e) => onOwn(e.currentTarget.checked)} />
      </Group>
      {own ? (
        children
      ) : (
        <Text size="xs" c="dimmed">
          Follows the collection ({follows})
        </Text>
      )}
    </Stack>
  );
}

function ItemStyleModal({ target, onClose }: { target: Extract<StyleTarget, { kind: "items" }>; onClose: () => void }) {
  const invalidate = useInvalidateCollections();
  const cur = target.style ?? {};
  const def = target.collection;
  const hasPoints = (target.places?.length ?? 0) + (target.notes?.length ?? 0) > 0;
  const hasLines = (target.features?.length ?? 0) > 0;
  const count = (target.places?.length ?? 0) + (target.notes?.length ?? 0) + (target.features?.length ?? 0);
  const [color, setColor] = useState(cur.color ?? "");
  const [icon, setIcon] = useState<MarkerIcon | "">(cur.icon ?? "");
  const [ownSize, setOwnSize] = useState(cur.size !== undefined);
  const [size, setSize] = useState(cur.size ?? def?.style?.size ?? DEFAULT_ITEM_STYLE.size);
  const [ownOpacity, setOwnOpacity] = useState(cur.opacity !== undefined);
  const [opacity, setOpacity] = useState(cur.opacity ?? def?.style?.opacity ?? DEFAULT_ITEM_STYLE.opacity);
  const [ownWidth, setOwnWidth] = useState(cur.width !== undefined);
  const [width, setWidth] = useState(cur.width ?? def?.style?.width ?? DEFAULT_ITEM_STYLE.width);

  const save = useMutation({
    mutationFn: (reset: boolean) => {
      const style: ItemStyle = reset
        ? {}
        : {
            ...(color ? { color } : {}),
            ...(hasPoints && icon ? { icon } : {}),
            ...(hasPoints && ownSize ? { size } : {}),
            ...(ownOpacity ? { opacity } : {}),
            ...(hasLines && ownWidth ? { width } : {}),
          };
      return api.styles({
        places: target.places,
        notes: target.notes,
        features: target.features,
        style: Object.keys(style).length ? style : null,
      });
    },
    onSuccess: async () => {
      await invalidate();
      onClose();
    },
    onError: (err) => notifyError(err),
  });

  return (
    <Modal opened onClose={onClose} title={`Style ${target.title}`}>
      <Stack>
        {count > 1 && (
          <Text size="xs" c="dimmed">
            Applies to {count} items.
          </Text>
        )}
        <ColorInput
          label="Colour"
          description="Empty: follow the collection"
          placeholder={def?.color ? `Collection (${def.color})` : "Collection"}
          value={color}
          onChange={setColor}
          swatches={[...TRACK_COLORS]}
          format="hex"
        />
        {hasPoints && (
          <SliderRow label="Marker">
            <IconPicker
              value={icon || null}
              onChange={(v) => setIcon(v ?? "")}
              color={color || def?.color || NEUTRAL_GREY}
              follow={{ icon: def?.icon ?? null, color: def?.color ?? NEUTRAL_GREY }}
            />
          </SliderRow>
        )}
        {hasPoints && (
          <Own
            label="Marker size"
            own={ownSize}
            onOwn={setOwnSize}
            follows={sizeLabel(def?.style?.size ?? DEFAULT_ITEM_STYLE.size)}>
            <Slider min={0.5} max={2.5} step={0.1} value={size} onChange={setSize} label={sizeLabel} />
          </Own>
        )}
        {hasLines && (
          <Own
            label="Line width"
            own={ownWidth}
            onOwn={setOwnWidth}
            follows={`${def?.style?.width ?? DEFAULT_ITEM_STYLE.width}px`}>
            <Slider min={1} max={10} step={0.5} value={width} onChange={setWidth} label={(v) => `${v}px`} />
          </Own>
        )}
        <Own
          label="Opacity"
          own={ownOpacity}
          onOwn={setOwnOpacity}
          follows={pctLabel(def?.style?.opacity ?? DEFAULT_ITEM_STYLE.opacity)}>
          <Slider min={0.1} max={1} step={0.05} value={opacity} onChange={setOpacity} label={pctLabel} />
        </Own>
        <Group justify="space-between">
          <Button variant="subtle" color="gray" onClick={() => save.mutate(true)} loading={save.isPending}>
            Reset to the collection&apos;s
          </Button>
          <Button onClick={() => save.mutate(false)} loading={save.isPending}>
            Apply
          </Button>
        </Group>
      </Stack>
    </Modal>
  );
}
