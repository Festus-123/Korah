# Korah

Korah is a local QA agent for the browser. It attaches to your own Chrome through the
DevTools Protocol, reads test cases from a Google Sheet, executes them with Playwright,
records verdicts and evidence back to the sheet, and keeps a detailed action log.

An AI agent (Claude Code, agy, or another CLI agent) does the reasoning. Korah does the
hands-on work: browser control, snapshots, tracing, evidence, and sheet bookkeeping.

> **Status:** early development (`0.0.0`). The local bridge described under
> [What works today](#what-works-today) is usable. Everything under
> [Roadmap](#roadmap) is designed but not built yet.

## Why Korah

- **Your browser, your session.** Korah drives a real Chrome profile you control, so logins,
  extensions and 2FA behave as they do for you.
- **Sheet-driven.** Test cases live in a Google Sheet. Korah writes the actual result, status,
  severity, recommendation and evidence back to the same row.
- **Evidence you can share.** For failures Korah builds one composite image (the real page
  screenshot plus a details panel) and uploads it to an image host.
- **Traceable.** Every action is logged to `logs/korah.log` and `logs/actions.jsonl`, and each
  run can save a Playwright `.zip` trace.
- **Cost-aware.** Snapshots are text-based by default, and deterministic runs can skip
  screenshots to save agent tokens.
- **Human in the loop.** Korah is meant to pause for 2FA, CAPTCHA, payments and destructive
  actions so you can complete them manually.

## What works today

Korah is an [AdonisJS](https://adonisjs.com/) 6 command-line application. When it runs it:

1. Attaches to Chrome on the remote debugging port (default `9222`).
2. Connects to your Google Sheet through an Apps Script web app.
3. Exposes a localhost HTTP bridge at `http://127.0.0.1:3344`.
4. Lets an AI agent drive tests through that bridge.

### Bridge endpoints

| Endpoint                       | Purpose                                                                                       |
| ------------------------------ | --------------------------------------------------------------------------------------------- |
| `GET /claude/status`           | Chrome connection, sheet configuration, open tabs, active run                                 |
| `GET /claude/tabs`             | List open Chrome tabs                                                                         |
| `GET /claude/snapshot`         | Accessibility tree with element refs (`e1`, `e2`, ...) and optional screenshot                |
| `POST /claude/run/start`       | Start a run and Playwright tracing                                                            |
| `POST /claude/action`          | Execute one step: `click`, `fill`, `goto`, `new_tab`, `switch_tab`, `press`, `wait`, `assert` |
| `POST /claude/run/finish`      | Stop tracing, build and upload evidence for non-pass verdicts                                 |
| `POST /claude/evidence/upload` | Build and upload an evidence composite on demand                                              |
| `GET /claude/sheets/tabs`      | List sheet tabs                                                                               |
| `GET /claude/sheets/cases`     | Fetch test cases                                                                              |
| `POST /claude/sheets/update`   | Write a result to a case row                                                                  |
| `POST /claude/sheets/add`      | Add a new case                                                                                |

The bridge binds to localhost only. Do not expose it to a network.

## Requirements

- Node.js 22 or newer
- Google Chrome
- A Google Sheet with the Korah Apps Script web app deployed (see [Setup](#setup))
- An AI agent CLI such as Claude Code or agy (optional but expected for real runs)
- An [imgbb](https://api.imgbb.com/) API key for failure evidence (optional)

## Setup

```bash
git clone <your-fork-or-this-repo> korah
cd korah
npm install
cp .env.example .env       # then fill in the values
```

1. **Generate an app key** for the `APP_KEY` variable:
   ```bash
   node ace generate:key
   ```
2. **Deploy the sheet script.** Open your Google Sheet, go to _Extensions > Apps Script_,
   paste the sheet script, set a secret token, and deploy it as a web app. Put the web app URL
   in `QA_SHEET_WEBAPP_URL` and the token in `QA_SHEET_SECRET`.
3. **Start Chrome with the debugger on a dedicated profile.** Recent Chrome versions refuse
   remote debugging on the default profile, so a separate `--user-data-dir` is required.
   Korah prints the exact command for your OS if it cannot find the debugger.

   Windows example:

   ```powershell
   & "C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir="$env:USERPROFILE\korah-chrome-profile"
   ```

4. **Start Korah:**
   ```bash
   node ace run:qa --auto-connect --brain claude
   ```
   Check `http://127.0.0.1:3344/claude/status` shows `cdpConnected: true`.
5. **Open your agent in the project** and ask it to run your cases. `CLAUDE.md` tells Claude Code
   how to use the bridge.

> A sample Apps Script (`example.code.gs`) currently lives outside this repository. Moving a
> template into the repo is part of the roadmap. Never commit a real secret token.

## Android phone over USB (v1.0.2)

Korah can run the same sheet-driven tests against a native Android app on a real phone.

```bash
# desktop Chrome (default, unchanged)
node ace run:qa --brain claude --auto-connect --platform desktop

# Android phone over USB
node ace run:qa --brain claude --auto-connect --platform mobile
node ace run:qa --brain claude --auto-connect --platform mobile --device <serial>
```

Set `APP_PACKAGE` in `.env` first. On start, Korah prints a preflight checklist and tells you
what is missing. The phone needs:

1. Developer options on (Settings, About phone, tap Build number 7 times).
2. USB debugging on.
3. USB mode set to file transfer, with a data cable.
4. The computer authorised ("Allow USB debugging?", tick Always allow).
5. Xiaomi, Redmi and POCO only: also "USB debugging (Security settings)" and "Install via USB".
6. The screen unlocked and awake, and the app installed.

Tip: `scrcpy -s <serial>` in another terminal mirrors the screen if you need to handle a 2FA code,
CAPTCHA or payment by hand. Limits: plain ASCII typing only, and screens with video or
animations may fall back to a screenshot. See `CHANGELOG.md`.

### Email codes and test accounts on a phone

Sign-up and login flows usually email a code. During a mobile run, Claude can ask Korah to open a
single Chrome tab on the public Mailinator inbox and read the newest message, without leaving the
app:

```bash
curl -X POST localhost:3344/claude/mail/mark -d '{"address":"mtester001@mailinator.com"}'   # before tapping "Send code"
curl -X POST localhost:3344/claude/mail/wait -d '{"address":"mtester001@mailinator.com","timeoutSec":90}'
```

The reply lists `codes` and `links`. New accounts are written to `credentials.md` with a `[MOBILE]`
tag through `POST /claude/credentials/mobile`. Mailinator inboxes are public, so use them only for
throwaway test accounts.

## Configuration

All settings live in `.env`. See [`.env.example`](.env.example) for the full list.

| Variable                       | Meaning                                               |
| ------------------------------ | ----------------------------------------------------- |
| `QA_BRAIN_MODE`                | `claude`, `agy` or `nebula`                           |
| `QA_BRIDGE_PORT`               | Port for the localhost bridge (default `3344`)        |
| `QA_CDP_PORT`                  | Chrome remote debugging port (default `9222`)         |
| `QA_SHEET_WEBAPP_URL`          | Apps Script web app URL                               |
| `QA_SHEET_SECRET`              | Token the web app expects                             |
| `QA_DETERMINISTIC_SCREENSHOTS` | Set `false` to skip screenshots in deterministic runs |
| `IMGBB_API_KEY`                | Enables uploading failure evidence                    |

`.env`, `logs/` and `traces/` are git-ignored. Logs redact secrets and strip base64 screenshots,
but treat them as sensitive anyway.

## Development

```bash
node ace test unit      # run the unit tests
npm run typecheck       # TypeScript check
npm run lint            # ESLint
npm run format          # Prettier
```

See [CONTRIBUTING.md](CONTRIBUTING.md) before opening a pull request.

## Roadmap

The next milestone (v1.0.3) turns Korah into an agent-driven tool served over MCP:

- Preflight that launches Chrome and validates the sheet connection.
- Prompted, hidden-input setup for the sheet and docs web app URL and token, so nothing is
  hardcoded and any sheet can be used.
- Sheet analysis, so Korah learns each sheet's layout.
- Per-user memory in `~/.korah/` with workspaces, conversations you can continue or restart,
  and cached per-case scripts for cheap re-runs.
- Deterministic batches with adaptive snapshots, and images sent to the agent only when needed.
- Korah-owned bookkeeping, so a new agent session can resume where the last one stopped.
- Bug reports written to a Google Doc.
- An MCP server alongside the HTTP bridge.

Details are in the v1.0.3 section of the project draft. Track progress in
[CHANGELOG.md](CHANGELOG.md).

## Security

Korah controls a real browser with your sessions in it and handles API tokens. Read
[SECURITY.md](SECURITY.md) and report vulnerabilities privately.

## License

[MIT](LICENSE)
