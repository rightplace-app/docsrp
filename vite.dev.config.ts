import { defineConfig, type UserConfig } from "vite";
import { rightplaceAppletDevPreset } from "@rightplace/applet-build/vite-preset";
import buildConfig from "./vite.config.ts";

// Dev server for `rprp applet dev`: the dev preset with the build config's aliases.
const declared = (typeof buildConfig === "function"
  ? await (buildConfig as (env: { command: string; mode: string }) => UserConfig | Promise<UserConfig>)({ command: "serve", mode: "development" })
  : buildConfig) as UserConfig;
const dev = rightplaceAppletDevPreset();
export default defineConfig({
  ...dev,
  resolve: { ...(dev.resolve ?? {}), ...(declared.resolve?.alias ? { alias: declared.resolve.alias } : {}) },
});
