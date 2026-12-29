// A panel that slides in over the map from the right (Notes & Places, Map layers; docs/07-mobile-app.md#app-structure)
// and away again: drag it to the right, tap its ✕ or press Back. Its screen is a transparent modal with no native
// animation (app/(paired)/_layout.tsx), so the map stays drawn beneath and the slide happens here. Android's native
// stack has no swipe to go back, so this is plain PanResponder + Animated, like the day sheet: the panel slides
// on the native driver, the drag runs in JS.
import { router, useFocusEffect } from "expo-router";
import { type ReactNode, useCallback, useEffect, useMemo, useRef } from "react";
import { Animated, BackHandler, PanResponder, StyleSheet, useWindowDimensions, View } from "react-native";
import { Appbar, useTheme } from "react-native-paper";

/** A flick faster than this (px/ms) closes the panel whatever the distance dragged. */
const FLICK = 0.3;
/** How dark the map is beneath an open panel, seen while it's dragged. */
const SCRIM = 0.32;
/** Sliding all the way out takes this long (ms); less from part way. */
const CLOSE_MS = 220;

interface Props {
  title: string;
  /** Appbar buttons after the title. */
  actions?: ReactNode;
  children: ReactNode;
}

export function SidePanel({ title, actions, children }: Props) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  // translateX: 0 open, width off the screen's right edge.
  const pos = useRef(new Animated.Value(width)).current;
  const closing = useRef(false);

  const settle = useCallback(
    () => Animated.spring(pos, { toValue: 0, useNativeDriver: true, bounciness: 0 }).start(),
    [pos],
  );
  /** Slides out from `from` (px to the right), then leaves the screen. */
  const close = useCallback(
    (from = 0) => {
      if (closing.current) return;
      closing.current = true;
      const duration = Math.max(80, (CLOSE_MS * (width - from)) / width);
      Animated.timing(pos, { toValue: width, duration, useNativeDriver: true }).start(() => router.back());
    },
    [pos, width],
  );

  // Slide in once mounted.
  useEffect(settle, [settle]);

  const pan = useMemo(() => {
    const release = (dx: number, vx: number) => {
      if (vx > FLICK || (vx >= -FLICK && dx > width / 3)) close(Math.max(0, dx));
      else settle();
    };
    return PanResponder.create({
      // Drags to the right only, so taps, the lists' scrolling and the buttons inside still work.
      onMoveShouldSetPanResponder: (_, g) => g.dx > 10 && g.dx > Math.abs(g.dy) * 1.5,
      onPanResponderGrant: () => pos.stopAnimation(),
      onPanResponderMove: (_, g) => pos.setValue(Math.max(0, g.dx)),
      onPanResponderRelease: (_, g) => release(g.dx, g.vx),
      onPanResponderTerminate: (_, g) => release(g.dx, g.vx),
    });
  }, [pos, width, close, settle]);

  // Back slides the panel out too, but only while it's on top (not under the note or place it opened).
  useFocusEffect(
    useCallback(() => {
      const sub = BackHandler.addEventListener("hardwareBackPress", () => {
        close();
        return true;
      });
      return () => sub.remove();
    }, [close]),
  );

  const scrim = useMemo(
    () => pos.interpolate({ inputRange: [0, width], outputRange: [SCRIM, 0], extrapolate: "clamp" }),
    [pos, width],
  );

  return (
    <View style={styles.root}>
      <Animated.View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.scrim, { opacity: scrim }]} />
      <Animated.View
        style={[styles.panel, { backgroundColor: theme.colors.background, transform: [{ translateX: pos }] }]}
        {...pan.panHandlers}>
        <Appbar.Header>
          {/* On the map's side of the panel. */}
          <Appbar.Action icon="close" accessibilityLabel="Close" onPress={() => close()} />
          <Appbar.Content title={title} />
          {actions}
        </Appbar.Header>
        {children}
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scrim: { backgroundColor: "#000" },
  panel: { flex: 1, elevation: 8 },
});
