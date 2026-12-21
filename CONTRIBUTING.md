# Contributing to Korah

Thanks for helping improve Korah. This guide covers how to report problems, propose changes,
and get a pull request merged.

By taking part you agree to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Ways to contribute

- **Report a bug.** Open an issue with what you did, what you expected, and what happened.
  Include your OS, Node version, Chrome version, and the relevant lines from `logs/korah.log`.
  Remove tokens, URLs with secrets, and personal data first.
- **Suggest a feature.** Describe the problem you are solving before the solution. The
  [roadmap in the README](README.md#roadmap) shows what is already planned.
- **Improve docs.** Fixes to the README, setup steps, and comments are always welcome.
- **Send code.** See below.

Security problems should not go in public issues. Follow [SECURITY.md](SECURITY.md).

## Development setup

```bash
git clone <your-fork> korah
cd korah
npm install
cp .env.example .env
node ace generate:key      # paste the result into APP_KEY
```

You do not need a real sheet or API key to run the unit tests.

```bash
node ace test unit
npm run typecheck
npm run lint
npm run format
```

## Project layout

| Path | Contents |
|---|---|
| `commands/` | Ace commands, including `run:qa` |
| `app/services/` | Browser (CDP), execution engine, bridge, sheets client, evidence, logging |
| `app/types/` | Shared protocol types |
| `start/` | Environment schema and boot files |
| `tests/unit/` | Unit tests |

## Pull request checklist

1. Open or comment on an issue first for anything larger than a small fix.
2. Branch from the default branch with a descriptive name, such as `fix/snapshot-redaction`.
3. Keep the change focused. Separate refactors from behavior changes.
4. Add or update unit tests. Bug fixes should include a test that fails without the fix.
5. Make sure `node ace test unit`, `npm run typecheck` and `npm run lint` pass.
6. Update `README.md`, `.env.example` and `CHANGELOG.md` when behavior or configuration changes.
7. Explain what changed and why in the pull request description.

## Code guidelines

- TypeScript, formatted with Prettier. Run `npm run format`.
- Services should do one job and take their dependencies as constructor arguments, so they can
  be tested without a browser.
- **Never log or commit secrets.** Route anything that could hold a token, password, or
  screenshot through the redaction helpers in `app/services/redaction.ts`.
- Keep the HTTP bridge bound to `127.0.0.1`.
- Keep Korah deterministic where possible. Avoid sending snapshots or images to an agent unless
  the step needs them.

## Commit messages

Use short, imperative subjects, for example `Add retry to sheet updates`. Add detail in the
body when the reason is not obvious.

## Licensing

By contributing you agree that your contributions are licensed under the project's
[MIT License](LICENSE).
