import { rollup } from "rollup";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, "..");
const studioRoot = path.resolve(pkgRoot, "../..");
const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgRoot, "package.json"), "utf8"));

const workspaceMap = {
  "@pfs/schema": path.join(studioRoot, "shared/schema/dist/index.js"),
  "@pfs/vector-utils": path.join(studioRoot, "packages/vector-utils/dist/index.js"),
  "@pfs/core-engine": path.join(studioRoot, "packages/core-engine/dist/index.js"),
};

const outDir = path.join(pkgRoot, "veyview-bundle");
fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(path.join(outDir, "dist"), { recursive: true });

const bundle = await rollup({
  input: path.join(pkgRoot, "dist", "index.js"),
  external: ["fonteditor-core", "fonteditor-core/woff2/index.js"],
  plugins: [
    {
      name: "resolve-pfs-workspace",
      resolveId(source) {
        if (workspaceMap[source]) return workspaceMap[source];
        return null;
      },
    },
  ],
});

// Write self-contained bundle ONLY to veyview-bundle/dist/index.js so tsc incremental
// builds in dist/ are never polluted by bundled code.
await bundle.write({
  file: path.join(outDir, "dist", "index.js"),
  format: "esm",
  sourcemap: true,
});
await bundle.close();

for (const entry of fs.readdirSync(path.join(pkgRoot, "dist"))) {
  if (entry.endsWith(".d.ts")) {
    fs.copyFileSync(path.join(pkgRoot, "dist", entry), path.join(outDir, "dist", entry));
  }
}
fs.writeFileSync(
  path.join(outDir, "package.json"),
  JSON.stringify(
    {
      name: pkgJson.name,
      version: pkgJson.version,
      private: true,
      type: "module",
      main: "dist/index.js",
      types: "dist/index.d.ts",
      exports: {
        ".": {
          types: "./dist/index.d.ts",
          import: "./dist/index.js",
        },
      },
    },
    null,
    2,
  ),
);
