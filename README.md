# Deploy Console

Created by **VANKAYALAPATI DHANA DEEP** · [@dhanadeep6](https://github.com/dhanadeep6) · [MIT License](LICENSE)

Deploy Console is a self-hosted dashboard for deploying Node.js, Python, Go and Rust applications across a network. Manage servers, review releases and track deployments from one place. Start with SQLite or connect to SQL Server.

## Why I built it

This is my first open-source project. I built Deploy Console to make it easier to see what’s running on each server, review what changed in a release and roll back when something goes wrong.

If you’re trying the project for the first time, feedback on setup is especially welcome. Tell me where you got stuck, what you expected and which operating system you used.

[Architecture](docs/architecture.md) · [Operations](docs/operations.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Quick start

Use a current Node.js 24 release (24.2 or newer). Run these commands from the project root.

```sh
npm ci
npm run account -- operator admin
npm run check
npm start
```

The account command prints a generated password once. Save it privately. The start command builds the Git branches page before launching the server. Open [Deploy Console](http://127.0.0.1:8795) and sign in as **operator**. A fresh installation starts with an empty inventory. The initial SQLite warning from Node is expected.

| Task | Start here |
| --- | --- |
| Register a Windows host | Dashboard → Add server |
| Configure a repository, components, environments and targets | Applications → New application |
| Run a deployment, preflight or move | Deploy / Move |
| Review rollouts and failures | Jobs & Deploy logs, Monitoring, Gateway and Server logs |
| Review approvals and evidence | Release Requests, Approvals and Release Register |
| Run approved commands on independent hosts | Agents & Docker |

## Linux, cloud and model hosting

Read the [infrastructure guide](docs/infrastructure.md) before connecting a staging host. The new integrations require live infrastructure validation.

| Screen | Function |
| --- | --- |
| Linux & cloud | Import EC2 or Azure inventory, confirm an SSH fingerprint and provision a server |
| Containers | Deploy an image or Git repository, check health, inspect logs and switch slots |
| AI inference | Compare Ollama and vLLM streams side by side, inspect GPU usage and limit API keys by minute, day and monthly output |
| Users & roles | Delegate infrastructure capabilities to local accounts |
| Reviewers | Assign release reviewers without an external directory |

## Deployment paths

- [Windows servers](docs/operations.md#windows-deployments) use administrative shares, PsExec, IIS and PM2. Use a Windows console host for this path.
- [Outbound agents](docs/operations.md#agents-and-docker-deployments) run selected recipes under independent OS accounts. These jobs have a separate history and do not inherit Windows approval gates or automatic rollback.
- [Docker Compose](docs/operations.md#docker-compose) hosts the console with a persistent volume. The agent runs separately on the deployment host.

## Common commands

| Command | Purpose |
| --- | --- |
| `npm start` | Build the Git branches page and start the full console |
| `npm run check` | Check the configured database and Windows scripts |
| `npm run account -- observer viewer` | Create a local viewer |
| `npm run register -- lab` | Prepare a local agent configuration |
| `npm run agent -- data/agent-lab.json` | Start the registered agent after restarting the console |
| `npm run build` | Rebuild the Git branches page |
| `npm test` | Run local integration tests |

## Configuration

SQLite is automatic when both SQL credentials are blank. See [storage and accounts](docs/operations.md#storage-and-accounts) to configure SQL Server, access grants and approvals. Keep the console on a trusted management network. Never commit credentials, certificates, job output or environment files.

## Repository layout

| Directory | Contents |
| --- | --- |
| [src](src) | Express server, API routes, features, workflows and storage adapters |
| [web](web) | Browser interface and editable Git branch graph |
| [agents](agents) | Standalone outbound worker and Windows deployment scripts |
| [cli](cli) | Host registration and installation checks |
| [database](database) | SQLite schema and ordered SQL Server scripts |
| [examples](examples) | Sample Docker, Node.js, Python and Go recipes |
| [tests](tests) | Integration tests using temporary state |
| [docs](docs) | Architecture and operations guides |

## Contributing

You can help by testing a clean install, improving a deployment recipe or fixing a bug. See the [contribution guide](CONTRIBUTING.md) to get started. For security reports, follow the [private reporting instructions](SECURITY.md).

## License and credits

Deploy Console is released under the [MIT License](LICENSE). Copyright © 2026 VANKAYALAPATI DHANA DEEP.

See [third-party notices](THIRD_PARTY_NOTICES.md) for the libraries bundled with the Git branches page.

## Model comparison and operations

Open **AI inference → Load sample comparison** for a credential-free illustration. Connect a host and enable HTTPS for live requests. See [operator setup](docs/infrastructure.md#operator-setup) for authenticator enrollment, private GitHub builds, scheduled recovery checks and SQL Server migrations 07–08. Use **Users & roles → Server teams** for access limited to selected Linux hosts. Docker jobs persist in the deployment queue.
