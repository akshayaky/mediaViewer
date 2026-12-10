import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

function fontCompilerMiddleware(): Plugin {
  const compilerPkgDir = path.resolve(__dirname, "../../packages/font-compiler");

  return {
    name: "pfs-font-compiler-api",
    configureServer(server) {
      server.middlewares.use("/api/compile-font", (req, res) => {
        if (req.method !== "POST") {
          res.statusCode = 405;
          res.end(JSON.stringify({ status: "error", error: "Method not allowed" }));
          return;
        }

        const url = new URL(req.url ?? "/", "http://localhost");
        const format = (url.searchParams.get("format") || "ttf").toLowerCase();
        const allowed = new Set(["ttf", "otf", "woff", "woff2", "svg"]);
        if (!allowed.has(format)) {
          res.statusCode = 400;
          res.end(JSON.stringify({ status: "error", error: `Unsupported format: ${format}` }));
          return;
        }

        const chunks: Buffer[] = [];
        req.on("data", (c: Buffer) => chunks.push(c));
        req.on("end", () => {
          const body = Buffer.concat(chunks).toString("utf8");
          const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pfs-compile-"));
          const pyCmd = process.platform === "win32" ? "py" : "python3";

          const child = spawn(
            pyCmd,
            ["-m", "font_compiler", "build", "--stdin", "-o", tmpDir, "-f", format],
            {
              env: {
                ...process.env,
                PYTHONPATH: compilerPkgDir,
              },
            },
          );

          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (d: Buffer) => {
            stdout += d.toString("utf8");
          });
          child.stderr.on("data", (d: Buffer) => {
            stderr += d.toString("utf8");
          });

          child.on("error", (err) => {
            fs.rmSync(tmpDir, { recursive: true, force: true });
            res.statusCode = 500;
            res.setHeader("Content-Type", "application/json");
            res.end(JSON.stringify({ status: "error", error: String(err) }));
          });

          child.on("close", (code) => {
            try {
              if (code !== 0) {
                res.statusCode = 500;
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify({ status: "error", error: stderr || stdout }));
                return;
              }

              const result = JSON.parse(stdout) as {
                status: string;
                outputs?: Record<string, string>;
                validation?: unknown;
                error?: string;
              };

              const outPath = result.outputs?.[format];
              if (result.status !== "ok" || !outPath || !fs.existsSync(outPath)) {
                res.statusCode = 500;
                res.setHeader("Content-Type", "application/json");
                res.end(JSON.stringify({ status: "error", error: result.error || "Compilation failed" }));
                return;
              }

              const fileBytes = fs.readFileSync(outPath);
              const mimeMap: Record<string, string> = {
                ttf: "font/ttf",
                otf: "font/otf",
                woff: "font/woff",
                woff2: "font/woff2",
                svg: "image/svg+xml",
              };

              res.statusCode = 200;
              res.setHeader("Content-Type", mimeMap[format] || "application/octet-stream");
              res.setHeader("X-Font-Filename", path.basename(outPath));
              if (result.validation) {
                res.setHeader("X-Font-Validation", JSON.stringify(result.validation));
              }
              res.end(fileBytes);
            } catch (err) {
              res.statusCode = 500;
              res.setHeader("Content-Type", "application/json");
              res.end(JSON.stringify({ status: "error", error: String(err) }));
            } finally {
              fs.rmSync(tmpDir, { recursive: true, force: true });
            }
          });

          child.stdin.write(body);
          child.stdin.end();
        });
      });
    },
  };
}

export default defineConfig({
  base: "./",
  plugins: [react(), fontCompilerMiddleware()],
  resolve: {
    preserveSymlinks: true,
  },
});
