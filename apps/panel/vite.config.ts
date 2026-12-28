import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // index.html is the panel, landing.html the public site. The Worker picks one by host name.
  build: { rolldownOptions: { input: ["index.html", "landing.html"] } },
});
