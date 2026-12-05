import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  base: "./",
  resolve: { alias: { "@": path.resolve(import.meta.dirname, "src") } },
  build: { outDir: "../dist/ui", emptyOutDir: true },
  server: { proxy: { "/eve": process.env.TEVE_DEV_URL ?? "http://127.0.0.1:3000" } },
});
