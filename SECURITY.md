# Security

Report suspected vulnerabilities privately to the repository maintainers. Use GitHub private vulnerability reporting when enabled. Avoid posting secrets, internal hostnames, customer data, exploit details or unredacted logs in public issues.

Provide the affected revision, operating system, storage mode, observed impact and a minimal reproduction using synthetic data.

## Operating the console

- Keep the management interface on a trusted network behind HTTPS. Set COOKIE_SECURE=true when using HTTPS.
- Limit access to account files, agent tokens, the session key, database backups, certificates and release evidence. Store private settings outside the source tree whenever possible.
- Review agent recipes, checkout permissions and installation scripts. Use a separate service identity for each host. Docker daemon access and Windows administrative shares carry significant privileges.
- Use staged rollouts. Test recovery and rollback before connecting production infrastructure. Agent jobs do not enforce the Windows approval workflow.
- Revoke exposed agent tokens and accounts promptly. Plan session-key rotation carefully because encrypted settings depend on the key.

The test suite uses isolated local state. It does not certify production readiness or cover every platform integration.
