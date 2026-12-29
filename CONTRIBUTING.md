# Contributing

Thanks for helping. Gooko is a small, intentionally restrained project with one maintainer, and the time to review
is what runs short, not the code.

Everyone taking part follows the [code of conduct](CODE_OF_CONDUCT.md).

## What to open directly vs. discuss first

- **Welcome as a pull request directly:** focused bug fixes, translation fixes or new locales, documentation fixes, and
  small, clear polish.
- **Open an issue first:** new features, UI redesigns, architecture changes, new platforms or source-control providers,
  cloud or account additions, and new dependencies. Unsolicited large feature or refactor pull requests may be closed
  without review.

## Languages

- **Issues (bugs, feature requests, questions):** English or Simplified Chinese (`中文`) are both welcome.
- **Code, comments, commit messages, pull requests, and docs:** English.

## Set up

```bash
pnpm install
pnpm verify:changed  # run it before every pull request: pnpm verify, plus what your changed paths call for
pnpm verify          # type check, lint, guard, tests
pnpm verify:ios      # iOS formatting and unit tests (swift-format, Xcode, XcodeGen)
pnpm desktop:dev     # the desktop app against a running server
pnpm demo --dev      # the same on made-up data, with a server of its own
```

[docs/install.md](docs/install.md) explains running a server; [docs/testing.md](docs/testing.md) how the tests are
organised. `AGENTS.md` holds the rules coding agents follow here, and they apply to people too.

## Pull requests

- **One problem per pull request**, with a concise description of what changed, why, and how you checked it.
- **AI-assisted changes are welcome, human ownership is required:**
  - Read and understand every line of the diff yourself. If you cannot explain how it works or debug it without an AI,
    do not open the pull request.
  - Disclose substantial AI assistance (beyond ordinary autocomplete) in the pull request description, and write the
    description and review replies in your own words: do not paste raw agent summaries.
  - "The checks pass" is not how you checked it: say what you ran or used and what you saw (the bug before and gone
    after, or the feature in use). A pull request nobody has read is closed.
- **Commit messages:** `type: description` or `type(scope): description` (`feat`, `fix`, `chore`, `docs`, `test`,
  `refactor`, `perf`, `build`, `ci`, `ui`, `copy`); no tool attributions or session
  links. The commit hook checks it.
- **Keep the repository generic:** no real names, hostnames, private IPs, home paths or company and project names in
  code, tests, docs or commit messages. Examples use `alice`, `acme/app`, `/Users/me`, `host.local`, `192.168.1.x` and
  `@example.com`. `scripts/guard.mjs` checks for most of this.
- **Interface text:** add the English in `apps/desktop/src/locales/en.json` and its Chinese in `zh-CN.json`; a new
  language is one more JSON file there (`apps/desktop/src/locales/README.md`). `pnpm i18n check` runs in `pnpm verify`.
- **Interface changes:** follow [docs/design-system.md](docs/design-system.md) and attach light and dark screenshots.
- **Icons:** `apps/desktop/src/icons/central.tsx` comes from a licensed set (Central Icons) that only the maintainer
  can generate from, so you cannot add one there yourself: ask for the icon in your issue or pull request, or draw it in
  the same style.
- **Dependencies:** new dependencies need a clear reason and must pass `pnpm licenses:check`.
- **Privacy:** redact logs and screenshots before posting them.

By contributing you agree that your contribution is licensed under the Apache License 2.0.

## Security problems

Report them privately through [GitHub’s private vulnerability reporting](https://github.com/yikZero/gooko/security/advisories/new),
never in a public issue. See [SECURITY.md](SECURITY.md).
