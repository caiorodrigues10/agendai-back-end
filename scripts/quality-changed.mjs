import { execFileSync, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";

const [tool, ...args] = process.argv.slice(2);
const extensions = {
  eslint: /\.ts$/,
  prettier: /\.ts$/,
};
if (!Object.hasOwn(extensions, tool)) throw new Error("Use eslint ou prettier.");

// -z preserva espaços e acentos. HEAD inclui as mudanças já preparadas para commit.
function paths(...args) {
  return execFileSync("git", [...args, "-z", "--", "src"], { encoding: "utf8" }).split("\0");
}

const files = [
  ...new Set([
    ...paths("diff", "--relative", "--name-only", "--diff-filter=ACMR", "HEAD"),
    ...paths("ls-files", "--others", "--exclude-standard"),
  ]),
].filter((file) => extensions[tool].test(file));

if (!files.length) {
  console.log("Nenhum arquivo alterado para " + tool + ".");
  process.exit(0);
}

// Executa a versão local via Node, sem depender de Bash ou de scripts .cmd.
const require = createRequire(import.meta.url);
const manifest = require.resolve(tool + "/package.json");
const { bin } = require(manifest);
const cli = resolve(dirname(manifest), typeof bin === "string" ? bin : bin[tool]);
if (tool === "eslint") args.push("--cache", "--cache-location", "node_modules/.cache/eslint");

// Limita o tamanho da linha de comando no Windows.
for (let i = 0; i < files.length; i += 100) {
  const batch = files.slice(i, i + 100);
  const result = spawnSync(process.execPath, [cli, ...args, "--", ...batch], { stdio: "inherit" });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exitCode = result.status ?? 1;
}
