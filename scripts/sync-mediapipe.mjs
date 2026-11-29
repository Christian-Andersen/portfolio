import { copyFile, mkdir, rm } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = resolve(root, "node_modules/@mediapipe/tasks-vision/wasm");
const target = resolve(root, "public/mediapipe/wasm");

const files = ["vision_wasm_internal.js", "vision_wasm_internal.wasm"];

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });

for (const file of files) {
  await copyFile(resolve(source, file), resolve(target, file));
}

console.log(`[mediapipe] Copied ${files.length} wasm runtime files to public/mediapipe/wasm`);
