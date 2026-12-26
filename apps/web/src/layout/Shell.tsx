import {
  ActionIcon,
  AppShell,
  Box,
  Group,
  Menu,
  Text,
  Tooltip,
  UnstyledButton,
  useComputedColorScheme,
  useMantineColorScheme,
} from "@mantine/core";
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { NavLink, Outlet, useLocation, useNavigate } from "react-router";
import { api } from "../api";
import logoMark from "../assets/logo-mark-64.png";
import { useUser } from "../auth/session";
import { useLiveStream } from "../live";
import { AppearanceModal } from "./AppearanceModal";

const NAV = [
  { to: "/map", label: "Map" },
  { to: "/collections", label: "Collections" },
  { to: "/tracks", label: "Tracks" },
  { to: "/devices", label: "Devices" },
  { to: "/imports", label: "Imports" },
  { to: "/health-data", label: "Health data" },
];

export function Shell() {
  const user = useUser();
  const navigate = useNavigate();
  const location = useLocation();
  const queryClient = useQueryClient();
  const { setColorScheme } = useMantineColorScheme();
  const colorScheme = useComputedColorScheme("light");
  useLiveStream();
  const [appearanceOpen, setAppearanceOpen] = useState(false);

  const items = user.role === "admin" ? [...NAV, { to: "/admin", label: "Admin" }] : NAV;
  const fullBleed = location.pathname.startsWith("/map");

  async function logout() {
    await api.auth.logout().catch(() => undefined);
    queryClient.clear();
    navigate("/login", { replace: true });
  }

  return (
    <AppShell header={{ height: 52 }} padding={0}>
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group gap="lg">
            <Group gap={8} wrap="nowrap">
              <img src={logoMark} alt="" width={28} height={28} />
              <Text fw={800} size="lg" c="orange">
                Outside
              </Text>
            </Group>
            <Group gap={4}>
              {items.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  style={({ isActive }) => ({
                    padding: "6px 12px",
                    borderRadius: 6,
                    color: "inherit",
                    textDecoration: "none",
                    fontWeight: isActive ? 700 : 500,
                    background: isActive ? "var(--mantine-color-default-hover)" : undefined,
                  })}>
                  {item.label}
                </NavLink>
              ))}
            </Group>
          </Group>
          <Group gap="xs">
            <Tooltip label="Toggle light/dark UI">
              <ActionIcon
                variant="subtle"
                aria-label="Toggle colour scheme"
                onClick={() => setColorScheme(colorScheme === "dark" ? "light" : "dark")}>
                {colorScheme === "dark" ? "☀" : "☾"}
              </ActionIcon>
            </Tooltip>
            <Menu position="bottom-end">
              <Menu.Target>
                <UnstyledButton px="sm">{user.displayName ?? user.username} ▾</UnstyledButton>
              </Menu.Target>
              <Menu.Dropdown>
                <Menu.Label>
                  {user.role} · {user.timezone}
                </Menu.Label>
                <Menu.Item onClick={() => setAppearanceOpen(true)}>Appearance…</Menu.Item>
                <Menu.Item onClick={() => void logout()}>Log out</Menu.Item>
              </Menu.Dropdown>
            </Menu>
          </Group>
        </Group>
      </AppShell.Header>
      <AppearanceModal opened={appearanceOpen} onClose={() => setAppearanceOpen(false)} />
      {/* Every page gets the same fixed area under the header. The document itself never scrolls (so no
          window scrollbar comes and goes, shifting the header between pages): ordinary pages scroll inside
          this box, with the scrollbar's space always reserved; the map fills it edge to edge. */}
      <AppShell.Main h="100dvh" style={{ display: "flex", flexDirection: "column", overflow: "hidden" }}>
        <Box
          p={fullBleed ? 0 : "md"}
          style={{
            flex: 1,
            minHeight: 0,
            overflowY: fullBleed ? "hidden" : "auto",
            scrollbarGutter: fullBleed ? undefined : "stable",
          }}>
          <Outlet />
        </Box>
      </AppShell.Main>
    </AppShell>
  );
}
