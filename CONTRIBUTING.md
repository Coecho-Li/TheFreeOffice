# Contributing

TheFreeOffice is free software. Contributions are accepted under the
Developer Certificate of Origin 1.1 (`DCO`) and inbound=outbound licensing:
code is LGPL-3.0-or-later, protocol specifications and design documents are
CC BY-SA 4.0, and test fixtures are CC BY-SA 4.0 or CC0 unless noted.

1. Sign every commit: `git commit -s`.
2. Keep changes scoped; the Nextcloud plugin lives in a separate repository
   (AGPL-3.0-or-later) and only talks over View API / WOPI protocols.
3. Do not add AGPL or GPL-incompatible code to this repository. Dependencies
   must be free/open-source licenses compatible with LGPL-3.0-or-later.
4. Update `spec/`, `conformance/`, capability registry entries and tests
   together with protocol or feature changes.
5. All compilation and test execution happens through GitHub CI; pull
   requests must pass CI before merge.
