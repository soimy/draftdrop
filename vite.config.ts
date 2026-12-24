import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

const persistTo = process.env.CF_PERSIST_TO?.trim();

export default defineConfig({
  plugins: [
    cloudflare({
      persistState: persistTo ? { path: persistTo } : true,
    }),
  ],
  server: {
    port: 8787,
  },
});
