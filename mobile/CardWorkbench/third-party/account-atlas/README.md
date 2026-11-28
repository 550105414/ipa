# Account Atlas 2.5 integration

Upstream: [Ckxkx/account-atlas](https://github.com/Ckxkx/account-atlas), version 2.5.
The unmodified upstream LICENSE and NOTICE.md are included alongside this file.

The offline platform catalog derives from the PRESETS table in app.js. Its PNGs
are byte-for-byte copies of third-party service icons in icons/, packaged as
data URIs so rendering does not contact the registered services. They identify
their respective services and are **not** relicensed under the application code license.
The wallet, sites, graph, search, add, and privacy glyphs are the original SVG
elements from index.html. The lookup and Expo integration code are Workbench adaptations.

The Atlas logo, launcher icons, donation image, online search, upstream scripts
and storage/sync implementation are not imported by this asset generator.
This Workbench integration is not an official Account Atlas release.

To regenerate only these static assets and notices, run import-assets.py with
Python 3.11+ and the original pinned 2.5 zip. No network or credentials are used.
