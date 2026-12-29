# Contributing

Issues and pull requests are welcome.

## Never include patient data

Do not put real patient or client information, real session audio, or real clinical notes in issues, pull requests, logs, screenshots, or test fixtures. Use invented text. If a bug only reproduces with real data, describe the shape of the data (length, format, language) instead of pasting it. Remove anything identifying from logs before attaching them.

## Reporting issues

Include the LocalScribe version, your OS and version, what you did, what you expected, and what happened. Security problems go through [SECURITY.md](SECURITY.md), not public issues.

## Pull requests

- Keep each change small and focused. Explain what it does and why.
- Windows and macOS are one product: do not add behavior that exists on only one platform unless the change is explicitly platform-specific.
- Do not add PHI to disk or logs.
- Run before submitting:
  ```sh
  pnpm install --frozen-lockfile
  pnpm --dir app typecheck
  pnpm --dir app exec vitest run --globals src/tests
  pnpm --dir app build
  ```
  and `cargo check` in `app/src-tauri` if you touched Rust.
- `app/src` is TypeScript. Do not commit compiled `.js`/`.jsx` next to `.ts`/`.tsx` sources; `pnpm --dir app check:ts-only-source` checks this.
- UI colors come from the design tokens in `packages/ui/tokens` and `app/src/styles/tokenCompat.css`, not hard-coded values.
- Do not change sidecar start-up order, runtime selection, or packaging paths without discussing it in an issue first.
- Do not commit binaries, model files, or Python virtual environments.

## License

By contributing you agree that your contribution is licensed under the Apache License 2.0 (see [LICENSE](LICENSE)). Do not submit code or data you do not have the right to license, including text from published psychological tests or manuals.
