// ============================================================
// Tauri 2 Sidecar & Standalone Browser Fallback Bridge
// ============================================================

import type { PFSProject, CompilerResponse, ExportConfig } from "@pfs/schema";

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.__TAURI_INTERNALS__);
}

/**
 * Invoke the bundled `binaries/font-compiler` sidecar when running inside
 * Tauri 2, or return a clear fallback instruction when running in browser mode.
 */
export async function compileFontViaSidecar(
  project: PFSProject,
  exportConfig: ExportConfig,
): Promise<CompilerResponse> {
  if (!isTauriRuntime()) {
    return {
      status: "error",
      error:
        "Browser mode: download .pfs.json and compile via `python -m font_compiler build --stdin -f " +
        exportConfig.formats.join(",") +
        "`.",
    };
  }

  // Dynamic import so pure Vite browser builds don't require Tauri plugins installed
  const modName = "@tauri-apps/plugin-shell";
  const shell = (await import(/* @vite-ignore */ modName)) as {
    Command: {
      sidecar: (
        name: string,
        args: string[],
      ) => {
        execute: (opts?: { input?: string }) => Promise<{
          code: number | null;
          stdout: string;
          stderr: string;
        }>;
      };
    };
  };

  const payload = JSON.stringify({
    ...project,
    exportConfig,
  });

  const cmd = shell.Command.sidecar("binaries/font-compiler", [
    "build",
    "--stdin",
    "--output-dir",
    exportConfig.outputDir,
    "--formats",
    exportConfig.formats.join(","),
  ]);

  const out = await cmd.execute({ input: payload });
  if (out.code !== 0) {
    return {
      status: "error",
      error: out.stderr || `Sidecar exited with code ${out.code}`,
    };
  }

  return JSON.parse(out.stdout) as CompilerResponse;
}
