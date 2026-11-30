# Security policy

## Reporting a vulnerability

Please do not open a public issue for security vulnerabilities.

Send a private report to the project maintainers with:

- affected version
- reproduction steps
- potential impact
- any suggested fix

## Scope

Relevant areas include:

- local file operations and path traversal
- plugin installation and plugin code execution
- update/download integrity checks
- account and skin handling
- local relay / network exposure

Plugins run with the launcher's privileges by design. Only install plugins from
sources you trust.
