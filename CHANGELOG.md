# Changelog

All notable changes to Korah are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow
[Semantic Versioning](https://semver.org/) once it reaches a first release.

## [1.0.2] - Android phone over USB

### Added

- `--platform <desktop|mobile>` flag and `KORAH_PLATFORM` in `.env`. Precedence: flag, then
  `.env`, then `desktop`, so existing setups are unchanged. Invalid values are rejected.
- `--device <serial>` (overrides `ANDROID_SERIAL`) and `--setup` (asks desktop vs mobile and
  saves it to `.env`).
- `KorahDriver` interface (`app/drivers/types.ts`), `DesktopWebDriver` over the unchanged Chrome
  stack, and `AndroidAdbDriver`, which drives a real phone (or emulator) through `adb`.
- Mobile preflight checklist: adb, device authorisation, target app, wake screen, animations
  off for the run (restored on exit, including Ctrl+C), optional `pm clear` per case.
- On-screen UI read through `uiautomator`, numbered `e1, e2, ...`; refs are cleared after every
  action. Idle-state failures fall back to a screenshot and set `degraded`.
- Safe `input text` escaping, refusal of non-ASCII text, redaction of typed secrets, a
  foreground-app boundary warning and a Xiaomi/Redmi/POCO hint.
- The local bridge and CLI now depend on small `BrowserPort` / `EnginePort` interfaces, so the
  same `/claude/*` endpoints work on mobile (plus `swipe`, `back`, `home`, `key` actions).
- Unit tests for the new platform selection, parsers, escaping, serialisation and driver.

### Added (mobile mail + accounts)

- Mobile runs can fetch emailed codes: `POST /claude/mail/mark`, `POST /claude/mail/wait` and
  `GET /claude/mail/inbox` drive one dedicated Chrome tab on the public Mailinator inbox (Chrome
  is attached over CDP, and launched if it is not running) and return the code(s) and link(s).
- `GET /claude/credentials/mobile/next` and `POST /claude/credentials/mobile` log accounts into
  `credentials.md` under a `[MOBILE]` section (`mtesterNNN@mailinator.com`, max 5, passwords are
  written to the file only and never returned).
- `CREDENTIALS_FILE` and `CHROME_PATH` settings.

### Notes

- Mobile runs need a local brain (`--brain claude` or `agy`); the Nebula WebSocket brain is
  desktop-only for now.
- No Playwright trace on mobile; evidence is a real phone screenshot in the same composite.

## [Unreleased]

### Added

- Open-source project files: `README.md`, `LICENSE` (MIT), `CONTRIBUTING.md`,
  `CODE_OF_CONDUCT.md`, `SECURITY.md` and this changelog.

### Changed

- Renamed the project from `qa-worker` to **Korah**: package name, CLI prompt (`korah> `),
  help text, log file (`logs/korah.log`) and default worker id (`local-korah`).
- Kept the `QA_*` environment variable names and the Nebula WebSocket route `/qa-worker`
  unchanged for compatibility with existing setups and servers.
- Package license changed from `UNLICENSED` to `MIT`.

### Planned (v1.0.3)

- Agent-driven operation served over MCP, with the HTTP bridge kept as a fallback.
- Preflight that launches Chrome and validates the sheet connection.
- Prompted, hidden-input setup for sheet and docs web app URL and token (no hardcoded values),
  plus separate `sheet.code.gs` and `docs.code.gs` Apps Script templates.
- Sheet analysis and per-sheet profiles.
- Per-user memory in `~/.korah/`: workspaces, continue or start new conversations, run ledger
  and cached per-case scripts.
- Deterministic batches with adaptive snapshots, and images sent to the agent only when needed.
- Bug-report writing to Google Docs.

## [0.0.0] - Initial development

### Added

- AdonisJS command `run:qa` that attaches to Chrome over the DevTools Protocol.
- Localhost HTTP bridge (`/claude/*`) for tabs, snapshots, actions, runs and evidence.
- Execution engine with `click`, `fill`, `goto`, `new_tab`, `switch_tab`, `press`, `wait` and
  `assert` actions, including counting all matches in assertions.
- Google Sheets client for fetching cases and writing results through an Apps Script web app.
- Evidence uploader and composer: one composite image (page screenshot plus notes) for failures.
- Action logger writing a readable log and structured JSONL, with secret and screenshot
  redaction.
- Playwright `.zip` tracing per run.
- Unit tests for the logger, redaction, protocol, CLI parser, execution engine, sheets client,
  evidence composer and uploader, and the bridge.

[Unreleased]: #
