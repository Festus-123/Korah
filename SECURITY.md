# Security Policy

Korah drives a real Chrome profile and handles API tokens, so security reports are taken
seriously.

## Supported versions

Korah is in early development. Only the latest commit on the default branch receives security
fixes.

## Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Report it privately using GitHub's *Report a vulnerability* button on the repository's
**Security** tab (private vulnerability reporting). If that is not available, open an issue that
says only that you have a security report and ask for a private channel, without including
details.

Please include:

- A description of the issue and its impact
- Steps to reproduce, or a proof of concept
- The affected version or commit
- Your OS, Node.js version and Chrome version, if relevant

You can expect an acknowledgement within a few days and an update once the report has been
assessed. Please give a reasonable amount of time to fix the problem before disclosing it
publicly. Credit is given in the changelog unless you prefer to stay anonymous.

## Areas of particular interest

- The localhost HTTP bridge (`127.0.0.1:3344`): anything that lets a web page, another local
  user, or another process drive the browser without authorization
- The Chrome DevTools debugging port (`9222`) and how Korah attaches to it
- Handling of the sheet token, image host key, model API keys and `.env` contents
- Secrets or personal data leaking into logs, traces, snapshots or uploaded evidence
- Command or script injection through test-case content read from a sheet
- Actions performed outside the intended target site

## Safe use

- Bind services to localhost only. Never expose port `9222` or `3344` to a network.
- Use a **dedicated Chrome profile** for testing, not your everyday one.
- Use dedicated test accounts, never production admin credentials.
- Never commit `.env`, Apps Script tokens, or files from `logs/` and `traces/`. Rotate any
  token that has been committed or shared.
- Treat uploaded evidence images as public. Check them for personal data before sharing.
- Review the Apps Script before deploying it, and restrict who can access the web app.
