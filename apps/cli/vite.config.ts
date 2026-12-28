import { defineConfig } from "vite";

// One file with everything in it, served by the panel at /rmock-tunnel.mjs.
export default defineConfig({
  ssr: { noExternal: true },
  build: {
    ssr: "src/index.ts",
    target: "node22",
    outDir: "../panel/dist",
    emptyOutDir: false,
    rollupOptions: { output: { entryFileNames: "rmock-tunnel.mjs" } },
  },
});
