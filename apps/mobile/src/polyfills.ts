// UUIDv7 (uuid package) needs crypto.getRandomValues, which Hermes doesn't provide.
import { getRandomValues } from "expo-crypto";

const g = globalThis as unknown as { crypto?: { getRandomValues?: unknown } };
g.crypto ??= {};
g.crypto.getRandomValues ??= getRandomValues;
