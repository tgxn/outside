// Vite's import.meta.glob, without pulling vite/client types into the pure package.
interface ImportMeta {
  glob<T>(pattern: string, options: { eager: true; import: "default" }): Record<string, T>;
}
