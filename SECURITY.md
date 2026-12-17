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

## Infrastructure trust boundaries

Only use dedicated, trusted SSH hosts. Independently verify host keys. Treat Docker access as host administrator access. Do not enroll untrusted hosts or deploy untrusted repositories. Enrollment can leave a public key behind after a failed verification. Review authorized_keys before retrying.

Use a dedicated DATA_ENCRYPTION_KEY before first use. New deployment keys, app configuration and Windows job parameters use authenticated encryption. Legacy plaintext data is not retroactively rewritten. The server hashes new agent tokens and model API keys. The agent configuration still contains the bearer credential, so restrict its file permissions. Protect environment files, keys, Docker metadata, agent configuration, snapshots and logs separately. Application logs may contain sensitive values even with literal redaction.

Use HTTPS and a trusted reverse proxy that replaces inbound forwarding headers. Block direct network access to the console port. Restrict the general dashboard to the management network. Only route the chat endpoint to API consumers. Avoid request-body logging. Set proxy rate and size limits before accepting untrusted traffic.

Container deployments and AI launches are separate from Windows release approval policies. Grant these permissions only to operators trusted to run code on all enrolled hosts. Remove platform grants and reviewer assignments before reusing usernames or access IDs.

## Infrastructure access

Use one console process, enable TOTP for privileged users, and protect the local account directory. Local filesystem administrators can reset factors. Removing a team member leaves independent direct permissions, API tokens and submitted jobs intact. Review these separately. Treat Docker access as privileged on each assigned host. Keep GitHub read tokens repository-specific and trust the remote host with access to them. Keep the model playground on HTTPS. Do not log request bodies or authorization headers at your proxy. Scheduled recovery checks create temporary plaintext database files, so use encrypted storage for the backup directory.
