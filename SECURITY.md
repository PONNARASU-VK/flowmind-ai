# Security

Report suspected vulnerabilities privately to the repository owner. Use GitHub private vulnerability reporting if enabled. Include the affected revision, expected behavior and a minimal example with synthetic data. Keep credentials, private messages and personal data out of issues and test artifacts.

## Before each push

- Review staged files with `git diff --cached --name-only` and inspect the changes locally.
- Keep credentials in the host secret store. Never expose secrets through frontend build variables or commit local environment files, database dumps, recovery keys, logs or screenshots.
- Use isolated test databases. Test fixtures and simulated verification responses do not provide production protection.
- Run the test suites and review dependency alerts. Check permissions and deployment changes before merging.

If a credential is exposed, revoke or rotate it immediately, invalidate affected sessions and review access logs. Removing the current file alone leaves earlier commits intact. Coordinate any history cleanup with the repository owner.
