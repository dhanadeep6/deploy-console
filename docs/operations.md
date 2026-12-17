# Operating Deploy Console

Run commands from the repository root. Start with the [quick start](../README.md#quick-start).

## Windows deployments

Run the console on Windows for IIS, PM2, shared folders, remote Git operations and PsExec. Obtain PsExec separately and set its path under Settings. Use an isolated management network. These workflows still require appropriate Windows privileges, administrative shares and host tools. Docker and Linux console hosts cannot perform the Windows operations.

Add source and target hosts under Servers. Leave immediate setup unchecked to record a server without changing the remote machine. Review paths and credentials before setup. Configure the application wizard for Node.js, Python or a compiled Go executable. Saving targets can write remote configuration files. Review preflight results before rollout. Validate the complete process on staging infrastructure first.

## Agents and Docker deployments

An agent polls outbound and runs named commands under its own OS account. No shared Windows administrator account is required. Try a local version check by stopping the console and running the following commands.

```sh
npm run register -- lab
npm start
```

In another terminal run `npm run agent -- data/agent-lab.json`. Open **Agents & Docker** and select **check-node**. This executes only `node --version`. The host polls every five seconds. Long builds can appear offline after 30 seconds without a poll.

For a remote host, edit a copy of [the example recipes](../examples/recipes.json). Keep only approved actions. The examples assume Linux, existing repositories, services and tools. Review Git sources and install scripts. Run the following on the console with your actual HTTPS origin and recipe path.

```sh
npm run register -- web-01 https://deploy.example.org examples/recipes.json
```

Restart the console to load targets.json. Transfer only agents/agent.js and data/agent-web-01.json securely to the host. Rename the JSON file to agent.json. Restrict access to the agent account and run `node agent.js` from that directory. Run one agent per host. Limit directory and service permissions. Prefer rootless Docker where available. Keep recipe files outside deployed code.

Agent jobs have their own queue and history. They do not inherit Windows approval gates, automatic rollback or blue/green behavior. Only global admins can queue actions. Each step runs without a shell with a 15-minute timeout and 8 MiB output limit per stream. Optional HTTP health checks retry ten times. A failure can leave partial changes. Offline hosts retain queued jobs indefinitely. Cancel queued jobs before revoking a target by removing its entry from targets.json and restarting the console. Interrupted running jobs require manual verification before resubmission.

## Storage and accounts

Both SQL credentials blank selects SQLite automatically. Inventory, releases, audit and Windows jobs use data/inventory.sqlite. Agent jobs use data/console.sqlite. Partial credentials stop startup. Switching databases does not migrate records.

Create a viewer with `npm run account -- observer viewer`. Use unique lowercase names and access IDs. Account creation refuses overwrites. Revoke an account by removing its `data/user-<name>.json` file. Recreate it to issue a new password. Passwords use salted scrypt hashes. Sessions use signed HTTP-only cookies with an eight-hour default lifetime. Protect data/session.key and any APP_SECRET_KEY because stored secrets depend on them.

SQLite roles come from local accounts. Admins can grant creation allowances under Application creators. For local approvals, create a separate reviewer account and configure the inventory database, for example `INSERT INTO tbl_DefaultUsers (userempid) VALUES ('reviewer');`. Review Approval settings before enabling approvals and email. Fresh SQLite installations default to mail off.

### SQL Server

Copy .env.example to .env. Set SQL_SERVER, SQL_PORT, SQL_USER and SQL_PASSWORD. Use a trusted TLS certificate. Set SQL_APP_DATABASE and SQL_DATABASE to DeployConsole. Set APP_SECRET_KEY to a persistent random secret generated with `node -p "require('node:crypto').randomBytes(48).toString('hex')"`.

On a fresh database run the scripts in [database/sql-server](../database/sql-server) in numeric order, 01 through 05. The agent store also creates dbo.ConsoleJobs at startup. SQL Server uses local authentication with database access grants. Create a local account with `npm run account -- operator viewer 1001` and grant the matching access ID in DeployConsole.

```sql
INSERT dbo.ConsoleAccess (APPN, ROLE, USR, STS)
VALUES ('Deployment:all', 'Admin', '1001', 1);
```

Use `Deployment:<app-code>` for a scoped grant. Optional SQL approvals require a directory matching [the approver adapter](../src/features/release-governance/approvers.js).

## Docker Compose

```sh
docker compose build
docker compose run --rm console node src/auth/local-accounts.js operator admin
docker compose run --rm console node cli/register-agent.js lab
docker compose up -d
docker compose cp console:/app/data/agent-lab.json ./agent.json
npm run agent
```

The container runs the web console as a non-root user. A named volume holds state. The port binds to localhost and the agent runs on the host. No Docker socket is mounted. Pass environment overrides explicitly through Compose. Check readiness at GET /api/health.

## Operations and testing

Use one console instance. Keep the default listener on loopback behind an HTTPS reverse proxy on a trusted network. Set COOKIE_SECURE=true with HTTPS. Back up state, accounts, keys, target configuration, evidence and certificates privately while stopped. Never commit deployment data.

Run `npm test` for isolated integration tests. GitHub Actions runs tests on Linux and Windows and builds the container on Linux. Verify Windows infrastructure, SQL Server, approval delivery and deployment recovery in your own environment.
