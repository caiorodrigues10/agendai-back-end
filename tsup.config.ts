import { defineConfig } from "tsup";
import { existsSync } from "node:fs";
import { cp } from "node:fs/promises";
import { join } from "node:path";

export default defineConfig({
  entry: [
    "src/**/*.ts",
    "!src/**/*.spec.ts",
    "!src/**/*.test.ts",
    "!src/tests/**",
    "!src/@types/**",
  ],
  outDir: "dist",
  format: ["cjs"],
  target: "es2022",
  splitting: false,
  sourcemap: true,
  clean: true,
  dts: false,
  external: [
    "@prisma/client",
    "ssh2",
    "dockerode",
    "docker-modem",
    "ssh-remote-port-forward",
    "testcontainers",
    "dockerode",
  ],
  esbuildOptions: (options) => {
    options.banner = {
      js: "const { createRequire } = require('module'); const { fileURLToPath } = require('url'); const { dirname } = require('path');",
    };
  },
  async onSuccess() {
    // Motor de camadas (1.3): fontes TTF do satori + stocks JPEG do sharp.
    // O resvg usa loadSystemFonts:false e o satori lê do registry — os dois
    // resolvem por estes caminhos em dist/modules/posts/templates/assets.
    const templateAssets = join("src", "modules", "posts", "templates", "assets");
    if (existsSync(templateAssets)) {
      // No Windows com Node 22, cpSync pode encerrar o processo sem lançar uma exceção.
      await cp(templateAssets, join("dist", "modules", "posts", "templates", "assets"), {
        recursive: true,
      });
    }
  },
});
