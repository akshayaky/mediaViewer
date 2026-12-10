"""
font_compiler.__main__
~~~~~~~~~~~~~~~~~~~~~~
CLI entry point.  Reads a PFS project JSON from stdin, compiles font files,
and writes a JSON response to stdout.

Usage::

    echo '{"metadata":{...},...}' | python -m font_compiler build --stdin
    python -m font_compiler build --stdin < project.pfs.json
    python -m font_compiler validate path/to/font.ttf
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import traceback


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        prog="font-compiler",
        description="Procedural Font Studio – font compiler CLI",
    )
    sub = parser.add_subparsers(dest="command")

    # --- build command --------------------------------------------------
    build_p = sub.add_parser("build", help="Build font from PFS project JSON")
    build_p.add_argument(
        "--stdin",
        action="store_true",
        help="Read project JSON from stdin",
    )
    build_p.add_argument(
        "--input", "-i",
        type=str,
        default=None,
        help="Path to project JSON file (alternative to --stdin)",
    )
    build_p.add_argument(
        "--output-dir", "-o",
        type=str,
        default=None,
        help="Directory for output font files (default: temp dir)",
    )
    build_p.add_argument(
        "--formats", "-f",
        type=str,
        default="ttf",
        help="Comma-separated output formats: ttf,otf,woff2",
    )

    # --- validate command -----------------------------------------------
    val_p = sub.add_parser("validate", help="Validate a font file")
    val_p.add_argument("font_path", type=str, help="Path to font file")

    args = parser.parse_args(argv)

    if args.command == "build":
        _cmd_build(args)
    elif args.command == "validate":
        _cmd_validate(args)
    else:
        parser.print_help()
        sys.exit(1)


def _cmd_build(args) -> None:
    try:
        # Read project data
        if args.stdin:
            raw = sys.stdin.read()
        elif args.input:
            with open(args.input, "r", encoding="utf-8") as f:
                raw = f.read()
        else:
            _error_exit("Either --stdin or --input is required")
            return

        try:
            project_data = json.loads(raw)
        except json.JSONDecodeError as exc:
            _error_exit(f"Invalid JSON input: {exc}")
            return

        # Determine output directory
        output_dir = args.output_dir
        if not output_dir:
            output_dir = tempfile.mkdtemp(prefix="pfs-build-")

        formats = [f.strip() for f in args.formats.split(",") if f.strip()]

        # Build
        from font_compiler.builder import build_font
        result = build_font(project_data, output_dir, formats)

        # Write result to stdout
        json.dump(result, sys.stdout, indent=2)
        sys.stdout.write("\n")
        sys.stdout.flush()

    except Exception as exc:
        _error_response(str(exc), traceback.format_exc())


def _cmd_validate(args) -> None:
    try:
        from font_compiler.validator import validate_font
        result = validate_font(args.font_path)
        json.dump(result, sys.stdout, indent=2)
        sys.stdout.write("\n")
        sys.stdout.flush()
    except Exception as exc:
        _error_response(str(exc), traceback.format_exc())


def _error_exit(message: str) -> None:
    _error_response(message)
    sys.exit(1)


def _error_response(message: str, tb: str | None = None) -> None:
    resp = {
        "status": "error",
        "error": message,
    }
    if tb:
        resp["traceback"] = tb
    json.dump(resp, sys.stdout, indent=2)
    sys.stdout.write("\n")
    sys.stdout.flush()


if __name__ == "__main__":
    main()
