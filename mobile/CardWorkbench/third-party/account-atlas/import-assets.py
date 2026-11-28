"""Rebuild the vendored Atlas 2.5 artwork/data without executing upstream JS.

Usage: python import-assets.py path/to/account-atlas-2.5.zip
This script reads only the pinned archive. It does not download anything.
"""
import base64
import hashlib
import json
from pathlib import Path
import re
import sys
import xml.etree.ElementTree as ET
from zipfile import ZipFile

ROOT = "account-atlas-2.5/"
SHA256 = "78509a4dc69066b52b4e39485de7bfa297fcf97313f885debd31e4b21d488ddc"
HERE = Path(__file__).resolve().parent
TARGET = HERE.parent.parent / "src" / "atlas-vendor"
BUTTONS = {"wallet": 'data-tab="home"', "sites": 'data-tab="sites"',
           "graph": 'data-tab="graph"', "search": 'id="openSearch"',
           "add": 'id="addBtn"', "privacy": 'data-act="mask"'}


def main(archive):
    with archive.open("rb") as f:
        if hashlib.file_digest(f, "sha256").hexdigest() != SHA256:
            raise ValueError("Not the reviewed Account Atlas 2.5 archive")
    with ZipFile(archive) as z:
        source = z.read(ROOT + "app.js").decode()
        block = source.split("const PRESETS = [", 1)[1].split("];", 1)[0]
        rows = re.findall(r"\['([^'\n]+)', '([a-z0-9.-]+)', '([^'\n]+)', '(#[a-fA-F0-9]{6})'\]", block)
        if len(rows) < 100 or len({r[1] for r in rows}) != len(rows):
            raise ValueError("Unexpected or duplicated preset")
        catalog = []
        for name, domain, category, color in rows:
            data = z.read(ROOT + "icons/" + domain + ".png")
            if not data.startswith(b"\x89PNG\r\n\x1a\n"):
                raise ValueError("Unexpected icon format: " + domain)
            catalog.append(dict(name=name, domain=domain, category=category, color=color,
                                icon="data:image/png;base64," + base64.b64encode(data).decode("ascii")))
        html = z.read(ROOT + "index.html").decode()
        controls = {}
        for key, marker in BUTTONS.items():
            buttons = re.findall(r"<button\b[^>]*" + re.escape(marker) + r"[^>]*>.*?</button>", html, re.S)
            if len(buttons) != 1:
                raise ValueError("Unexpected button: " + key)
            svg = re.search(r"<svg\b.*?</svg>", buttons[0], re.S).group()
            for node in ET.fromstring(svg).iter():
                if (node.tag not in {"svg", "path", "circle", "rect"}
                    or not set(node.attrib) <= {"class", "viewBox", "d", "cx", "cy", "r", "x", "y", "width", "height", "rx"}):
                    raise ValueError("Unexpected SVG element or attribute: " + key)
            controls[key] = svg
        TARGET.mkdir(parents=True, exist_ok=True)
        notices = {name: z.read(ROOT + name).decode("utf-8") for name in ("NOTICE.md", "LICENSE")}
        for name, data in [("platforms.generated.json", catalog), ("controls.generated.json", controls), ("legal.generated.json", notices)]:
            (TARGET / name).write_text(json.dumps(data, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
        for filename in ("LICENSE", "NOTICE.md"):
            (HERE / filename).write_bytes(z.read(ROOT + filename))
    print(f"Imported {len(catalog)} offline service icons and {len(controls)} UI glyphs.")


if __name__ == "__main__":
    main(Path(sys.argv[1]))
