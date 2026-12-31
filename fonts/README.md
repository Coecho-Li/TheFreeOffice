# Fonts

`manifest.json` is the baseline manifest for free-licensed fonts planned for v1 packages. This MVP does not vendor font binaries; packaging/CI jobs must download the pinned upstream release, verify license/fsType and fill `sha256` before producing packages.

Rules (summary of 0050/F5):

- Never bundle proprietary fonts (Arial, Times New Roman, Calibri, Cambria, CJK system fonts, Wingdings/Webdings/Symbol).
- Substitution mapping is single-sourced in `packages/core/src/fonts.ts` (`FONT_SUBSTITUTIONS`) and reproduced in `packages/core/src/fonts.ts` tests.
- Missing fonts are non-blocking: show a banner and keep original font names.
- CJK SC is the default APK pack; TC/JP/KR are optional, user-installed language packs with license + SHA-256 shown before installation.
- PDF export embeds only fonts whose fsType permits embedding.
