import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  build: {
    target: "es2022",
    rolldownOptions: {
      input: {
        main: "index.html",
        voiceAi: "voice-ai/index.html",
      },
    },
  },
});
