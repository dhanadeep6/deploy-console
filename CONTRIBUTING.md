# Contributing

Use Node.js 24.2 or newer in the Node 24 line. Start from a clean checkout without production credentials.

```sh
npm ci
npm run build
npm run check
npm test
```

Read the [architecture guide](docs/architecture.md) before moving routes or modifying workflow registration. Keep API paths stable for existing clients. For changes to storage, update the SQLite schema, SQL Server scripts and integration tests together.

Use temporary data and synthetic server names in tests. Avoid connecting tests to a real infrastructure inventory. Keep generated bundles, accounts, secrets and runtime data out of patches.

In a pull request, describe the behavior changed, tests run, database or configuration changes and any platform limitations. Include screenshots for visual changes after removing identifying information. Report security concerns privately as described in [SECURITY.md](SECURITY.md).
