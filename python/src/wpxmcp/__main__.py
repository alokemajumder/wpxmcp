"""Launcher: find Node.js, check its version, and hand over to the bundled server."""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
from pathlib import Path

MIN_NODE = 22
SERVER = Path(__file__).with_name("server.mjs")


def _node() -> str:
    """Path to a usable Node.js, or exit with an instruction a person can follow."""
    node = os.environ.get("WPXMCP_NODE") or shutil.which("node")
    if not node:
        sys.exit(
            f"wpxmcp needs Node.js {MIN_NODE} or newer, and no `node` was found on PATH.\n"
            "Install it from https://nodejs.org, or set WPXMCP_NODE to the node binary."
        )
    try:
        out = subprocess.run([node, "--version"], capture_output=True, text=True, timeout=15).stdout.strip()
        major = int(out.lstrip("v").split(".")[0])
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit(f"wpxmcp could not run `{node} --version`. Set WPXMCP_NODE to a working Node.js {MIN_NODE}+ binary.")
    if major < MIN_NODE:
        sys.exit(f"wpxmcp needs Node.js {MIN_NODE} or newer; `{node}` is {out}. Upgrade it, or set WPXMCP_NODE.")
    return node


def main() -> None:
    if not SERVER.is_file():
        sys.exit("wpxmcp is missing its bundled server (server.mjs). Reinstall the package.")
    node = _node()
    args = [node, str(SERVER), *sys.argv[1:]]
    if os.name == "nt":
        # Windows has no exec that keeps stdio attached, so stay as the parent.
        try:
            sys.exit(subprocess.call(args))
        except KeyboardInterrupt:
            sys.exit(130)
    # Replace this process: stdin/stdout are the MCP transport, and signals
    # from the client must reach the server directly.
    os.execv(node, args)


if __name__ == "__main__":
    main()
