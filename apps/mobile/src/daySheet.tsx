// The map's bottom sheet: the days shown (a day, week, month, year or any range of days), with arrows that
// step by the same unit and jump to the previous/next one with data, then whatever the map passes in (the
// legend and the live row). Drag it up, or tap its handle or the title, to open the presets, calendar and
// histogram (src/dayCalendar.tsx); picking there shows it and closes the sheet. Back closes it too, while the map
// is on top. Plain PanResponder + Animated, so no native gesture library: the sheet slides on the native driver,
// the drag runs in JS. It sits above the system navigation bar, whose strip is filled in the sheet's colour (over
// the calendar waiting below). The strip takes the touches that land on it, so a swipe up from the bottom edge to
// go home or switch apps never reaches the sheet, and a drag the system takes over anyway (it cancels the touch)
// puts the sheet back where it was.
import { type DayRangeSel, nextRange, rangeUnit, stepRange } from "@outside/shared";
import { useFocusEffect } from "expo-router";
import { type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import { Animated, BackHandler, PanResponder, Pressable, StyleSheet, View } from "react-native";
import { IconButton, Surface, Text, useTheme } from "react-native-paper";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { CALENDAR_H, DayCalendar } from "./dayCalendar";
import { rangeTitle } from "./lib/rangeTitle";

/** A flick faster than this (px/ms) opens or closes the sheet whatever the distance dragged. */
const FLICK = 0.3;

interface Props {
  /** The days the map shows. */
  sel: DayRangeSel;
  /** Today's day number. */
  today: number;
  tz: string;
  trackIds: string[];
  trackColors: Map<string, string>;
  onSelect: (sel: DayRangeSel) => void;
  /** The previous or next day, week, month… (the selection's unit) with data. */
  onJump: (dir: "prev" | "next") => void;
  /** Buttons that ride above the sheet (the map's own, such as locate). */
  buttons: ReactNode;
  /** The closed sheet's height, which the map keeps the day's tracks clear of. */
  onClosedHeight: (h: number) => void;
  children: ReactNode;
}

export function DaySheet({
  sel,
  today,
  tz,
  trackIds,
  trackColors,
  onSelect,
  onJump,
  buttons,
  onClosedHeight,
  children,
}: Props) {
  const theme = useTheme();
  const { bottom } = useSafeAreaInsets();
  const { title, sub } = rangeTitle(sel, today);
  const unit = rangeUnit(sel);
  const atToday = sel.to >= today;
  // translateY: CALENDAR_H when closed (the calendar below the screen's edge), 0 when open.
  const pos = useRef(new Animated.Value(CALENDAR_H)).current;
  const [open, setOpen] = useState(false);
  // Where the sheet was last sent, for a drag to start from (a native-driven value can't be read synchronously).
  const target = useRef(CALENDAR_H);
  // The calendar mounts on first use, so the year's /days isn't fetched until someone looks.
  const [used, setUsed] = useState(false);

  const snap = useRef((toOpen: boolean) => {
    setOpen(toOpen);
    if (toOpen) setUsed(true);
    target.current = toOpen ? 0 : CALENDAR_H;
    Animated.spring(pos, { toValue: toOpen ? 0 : CALENDAR_H, useNativeDriver: true, bounciness: 0 }).start();
  }).current;

  const pan = useMemo(() => {
    let start = 0;
    const clamp = (v: number) => Math.min(CALENDAR_H, Math.max(0, v));
    const release = (dy: number, vy: number) => {
      const at = clamp(start + dy);
      snap(vy < -FLICK || (vy <= FLICK && at < CALENDAR_H / 2));
    };
    return PanResponder.create({
      // Vertical drags only, so taps and the buttons inside still work.
      onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dy) > 8 && Math.abs(g.dy) > Math.abs(g.dx),
      onPanResponderGrant: () => {
        setUsed(true);
        pos.stopAnimation();
        start = target.current;
      },
      onPanResponderMove: (_, g) => pos.setValue(clamp(start + g.dy)),
      onPanResponderRelease: (_, g) => release(g.dy, g.vy),
      // Taken away (by the system's gesture navigation, or a scroll inside): not a release, so undo the drag.
      onPanResponderTerminate: () => snap(target.current === 0),
    });
  }, [pos, snap]);

  // Only while the map is on top: under Settings, an editor or the debug log, Back belongs to that screen.
  useFocusEffect(
    useCallback(() => {
      if (!open) return;
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        snap(false);
        return true;
      });
      return () => sub.remove();
    }, [open, snap]),
  );

  return (
    <>
      <Animated.View pointerEvents="box-none" style={[styles.wrap, { bottom, transform: [{ translateY: pos }] }]}>
        <View pointerEvents="box-none" style={styles.buttons}>
          {buttons}
        </View>
        <Surface
          style={styles.sheet}
          elevation={3}
          onLayout={(e) => onClosedHeight(e.nativeEvent.layout.height - CALENDAR_H + bottom)}
          {...pan.panHandlers}>
          <Pressable
            style={styles.handleArea}
            onPress={() => snap(!open)}
            accessibilityRole="button"
            accessibilityLabel={open ? "Close the calendar" : "Open the calendar"}>
            <View style={[styles.handle, { backgroundColor: theme.colors.outline }]} />
          </Pressable>
          <View style={styles.dayRow}>
            <IconButton
              icon="chevron-double-left"
              size={20}
              accessibilityLabel={`Previous ${unit} with data`}
              onPress={() => onJump("prev")}
            />
            <IconButton
              icon="chevron-left"
              size={20}
              accessibilityLabel={`Previous ${unit}`}
              onPress={() => onSelect(stepRange(sel, "prev"))}
            />
            <Pressable style={styles.dayLabel} onPress={() => snap(!open)}>
              <Text variant="titleSmall" numberOfLines={1} adjustsFontSizeToFit>
                {title}
              </Text>
              {sub && (
                <Text variant="bodySmall" style={{ color: theme.colors.onSurfaceVariant }}>
                  {sub}
                </Text>
              )}
            </Pressable>
            <IconButton
              icon="chevron-right"
              size={20}
              accessibilityLabel={`Next ${unit}`}
              disabled={atToday}
              onPress={() => onSelect(nextRange(sel, today))}
            />
            <IconButton
              icon="chevron-double-right"
              size={20}
              accessibilityLabel={`Next ${unit} with data`}
              disabled={atToday}
              onPress={() => onJump("next")}
            />
          </View>
          <View style={styles.extra}>{children}</View>
          <View style={{ height: CALENDAR_H }}>
            {used && (
              <DayCalendar
                sel={sel}
                today={today}
                tz={tz}
                trackIds={trackIds}
                trackColors={trackColors}
                open={open}
                onPick={(s) => {
                  onSelect(s);
                  snap(false);
                }}
              />
            )}
          </View>
        </Surface>
      </Animated.View>
      {/* Not pointerEvents="none": the closed sheet's calendar lies beneath, and the system's home and app-switch
          swipes start here. Touches that land on the strip stop here. */}
      <View style={[styles.navBar, { height: bottom, backgroundColor: theme.colors.elevation.level3 }]} />
    </>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0 },
  navBar: { position: "absolute", left: 0, right: 0, bottom: 0 },
  buttons: { alignSelf: "flex-end", gap: 16, padding: 12 },
  sheet: { borderTopLeftRadius: 20, borderTopRightRadius: 20, paddingHorizontal: 8 },
  handleArea: { alignItems: "center", paddingTop: 8, paddingBottom: 2 },
  handle: { width: 36, height: 4, borderRadius: 2, opacity: 0.6 },
  dayRow: { flexDirection: "row", alignItems: "center" },
  dayLabel: { flex: 1, alignItems: "center", justifyContent: "center", minHeight: 48 },
  extra: { paddingBottom: 8 },
});
