"""
Build standalone Tauri 2 sidecar binary for font-compiler using PyInstaller.

Usage:
    py build_sidecar.py
Outputs:
    ../../apps/desktop/src-tauri/binaries/font-compiler-<target-triple>[.exe]
"""

from __future__ import annotations

import os
import platform
import subprocess
import sys


def get_target_triple() -> str:
    sys_name = platform.system().lower()
    machine = platform.machine().lower()
    if sys_name == "windows":
        return "x86_64-pc-windows-msvc" if "64" in machine else "i686-pc-windows-msvc"
    if sys_name == "darwin":
        return "aarch64-apple-darwin" if "arm" in machine else "x86_64-apple-darwin"
    return "aarch64-unknown-linux-gnu" if "aarch64" in machine else "x86_64-unknown-linux-gnu"


def main() -> None:
    here = os.path.dirname(os.path.abspath(__file__))
    out_dir = os.path.abspath(
        os.path.join(here, "..", "..", "apps", "desktop", "src-tauri", "binaries")
    )
    os.makedirs(out_dir, exist_ok=True)

    triple = get_target_triple()
    name = f"font-compiler-{triple}"
    entry = os.path.join(here, "font_compiler", "__main__.py")

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--onefile",
        "--name",
        name,
        "--distpath",
        out_dir,
        "--clean",
        entry,
    ]
    print("Running:", " ".join(cmd))
    subprocess.check_call(cmd, cwd=here)


if __name__ == "__main__":
    main()
