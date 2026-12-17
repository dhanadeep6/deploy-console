# Architecture

The console runs as a single Node.js process. [src/server.js](../src/server.js) initializes the database, mounts the routes, recovers interrupted Windows jobs and serves [web/public](../web/public). Start from the project root so configuration and data paths resolve consistently.

## Request flow

1. The sign-in handler in `src/routes/auth.routes.js` verifies an account with `src/auth/local-accounts.js`. The session middleware refreshes permissions on requests.
2. The main navigation and screen handlers live in `web/public/js/app.js`. Companion scripts enhance the application wizard, Git, ownership, removal and release screens. Their order in `web/public/index.html` matters.
3. Core handlers in `src/routes` use `src/services` for permissions, validation, audit and job management. Feature-specific handlers in `src/features` retain their existing URL prefixes for client compatibility.
4. `src/database/connection.js` selects the SQL Server driver or SQLite adapter. The SQLite adapter handles the SQL patterns used in this project. Check new queries against both databases.

## Where to make changes

| Capability | Server module under src/features | Browser script under web/public/js |
| --- | --- | --- |
| Application wizard, gateways, preflight and script updates | application-setup | application-setup.js |
| Git graph and merge checks | git-branches | interface-and-git.js |
| Monitoring notes | server-diagnostics | interface-and-git.js |
| Application removal and restore | application-removal | application-removal.js |
| Creation allowances and ownership | application-creators | application-creators.js |
| Requests, approvals, evidence and register | release-governance | release-governance.js |

Edit the React graph in [web/src/git-branches](../web/src/git-branches). Run `npm run build` to produce the lazy-loaded bundle. The generated bundle stays out of Git.

## Execution boundaries

Windows work goes through `src/services/jobs.service.js` and registered workflows. The deployment workflow handles bootstrap, deployment, move, rollback and certificates. The Git, configuration and service control handlers live in `src/workflows/git-config-control.js`. The server copies the Windows script set as a unit. Keep the filenames in `agents/windows` synchronized with their callers.

Outbound agents poll the claim endpoint, run a configured local recipe and report completion. Their endpoints live in `src/routes/agents.routes.js`, storage in `src/database/agent-jobs.js` and worker in `agents/agent.js`. This queue is independent of the Windows job engine.

See [operations](operations.md) for installation, storage, credentials and deployment requirements.
