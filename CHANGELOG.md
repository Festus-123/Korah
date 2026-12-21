# Changelog

All notable changes to Korah are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow
[Semantic Versioning](https://semver.org/) once it reaches a first release.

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
