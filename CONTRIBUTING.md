# Contributing to Pistil Launcher

Thanks for helping improve Pistil Launcher.

## Development

```bash
npm install
npm start
```

Debug mode:

```bash
npm run dev
```

Build the Windows portable executable:

```bash
npm run dist
```

## Guidelines

- Keep pull requests focused; one feature or fix per PR.
- Follow the existing plain JavaScript / DOM style; do not introduce a build
  system for the renderer unless discussed first.
- Do not commit API keys, access tokens, local paths, logs, or personal data.
- Do not add large media files. Use a runtime download or document the asset
  source instead.
- Test the launcher on Windows before opening a PR. macOS/Linux build fixes are
  welcome, but mention which platform you tested.
- Be respectful in issues and discussions.

## Commit style

Short, imperative subjects are preferred:

```text
fix: restore skin overlay toggle
feat: add plugin sidebar
docs: update build instructions
```

## License

By contributing, you agree that your code contributions are licensed under the
project's MIT License.
