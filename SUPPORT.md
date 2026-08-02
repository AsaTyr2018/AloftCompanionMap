# Support

Use GitHub Issues for installation problems, bug reports, and feature requests. Select the matching issue form and include the application version, Aloft version, Windows version, reproduction steps, and relevant sanitized logs.

Before requesting support:

1. Confirm that Node.js 20 or newer is installed.
2. Run `npm test` from the project directory.
3. Confirm that `http://127.0.0.1:4173/api/status` responds while the server is running.
4. For live-mode problems, inspect `BepInEx/LogOutput.log` and confirm the runtime bridge is loaded.
5. Remove savegame contents, account identifiers, character names, and local user paths before sharing diagnostics.

Security vulnerabilities must not be reported in a public issue. Follow [SECURITY.md](SECURITY.md) instead.
