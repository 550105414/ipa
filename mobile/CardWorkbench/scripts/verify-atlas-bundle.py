"""Verify the offline Atlas DOM resources at their native lookup location, inside the signed archive."""
import argparse
from html.parser import HTMLParser
from pathlib import Path, PurePosixPath
import re
from zipfile import ZipFile


class LinkedAssets(HTMLParser):
    def __init__(self):
        super().__init__()
        self.assets = []

    def handle_starttag(self, tag, attributes):
        attrs = dict(attributes)
        if tag == "script" and "src" in attrs:
            self.assets.append((".js", attrs["src"]))
        if tag == "link" and "stylesheet" in (attrs.get("rel") or "").lower().split():
            self.assets.append((".css", attrs.get("href")))


def verify(archive, platform):
    if platform == ".apk":
        matcher = r"assets/www\.bundle/[^/]+\.html"
    elif platform == ".ipa":
        matcher = r"Payload/[^/]+\.app/www\.bundle/[^/]+\.html"
    else:
        raise ValueError("Expected an APK or IPA")
    entries = [path for path in archive.namelist() if re.fullmatch(matcher, path)]
    if not entries:
        raise ValueError("Offline DOM HTML missing from the installed app resource path")
    has_atlas = False
    for html in entries:
        parser = LinkedAssets()
        parser.feed(archive.read(html).decode("utf-8"))
        if not parser.assets:
            raise ValueError(f"Empty DOM HTML: {html}")
        has_icons = False
        has_styles = False
        # Names exposed by the Expo DOM bridge are part of its public message
        # contract and survive JS mangling. Look across all scripts linked by
        # this HTML, rather than assuming a specific file name or chunk layout.
        missing_actions = {b"onAddTodo", b"onEditTodo", b"onCompleteTodo"}
        for suffix, ref in parser.assets:
            if not ref or not re.fullmatch(r"(?:\./)?_expo/static/[\w./-]+", ref) or ".." in PurePosixPath(ref).parts:
                raise ValueError("Unexpected non-local DOM resource")
            if not ref.endswith(suffix):
                raise ValueError("Unexpected DOM resource type")
            asset = str(PurePosixPath(html).parent / ref)
            blob = archive.read(asset)  # also verifies ZIP CRC
            if not blob.strip():
                raise ValueError(f"Empty DOM asset: {asset}")
            if suffix == ".js":
                missing_actions = {name for name in missing_actions if name not in blob}
                if blob.count(b"data:image/png;base64,") >= 100:
                    has_icons = True
            if suffix == ".css" and b".aa-glyph" in blob:
                has_styles = True
        has_atlas |= has_icons and has_styles and not missing_actions
    if not has_atlas:
        raise ValueError("Atlas todo actions, stylesheet or bundled platform icons missing")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("package", type=Path)
    package = args.parse_args().package
    with ZipFile(package) as archive:
        verify(archive, package.suffix.lower())
    print("Verified offline Atlas HTML, JS, todo actions, stylesheet and platform icons inside", package.name)
