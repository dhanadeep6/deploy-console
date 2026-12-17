# Linux, cloud and AI operations

Use an isolated staging network. The Linux workflows are an initial release. They use the existing Express console and can run alongside Windows inventory and agents. Use a single console process. The single Docker worker resumes queued jobs after a restart. Running jobs become Interrupted. Check traffic and container state manually before retrying. Review [security guidance](../SECURITY.md).

## Enroll a host

1. Open **Linux & cloud → Linux server**. Enter the IP and SSH port.
2. Compare the SHA256 fingerprint with the host console through a trusted channel. The challenge expires in five minutes.
3. Use root or a sudo account with a one-time password or unencrypted private key. Key-based login requires noninteractive sudo. The console adds a unique deploy key and verifies access before saving the encrypted private key. It refuses unrelated existing deploy accounts.
4. Optionally install Docker through the Debian or Ubuntu package manager. This grants deploy access to the Docker group. Verify the result through **Check health**. The check shows CPU, memory, disk and running containers on demand. It does not collect a time series.

Set DATA_ENCRYPTION_KEY before the first deployment, using an independent random secret of at least 32 characters. Keep that value and the original session key secure and stable. Changing the encryption key without re-encryption prevents decryption.

## Cloud discovery

Supply credentials to the server process through a secure environment. AWS uses AWS_REGION, AWS_ROLE_ARN and an existing AWS credential chain with permission to assume the role and describe instances. Azure uses AZURE_TENANT_ID, AZURE_CLIENT_ID, AZURE_CLIENT_SECRET and AZURE_SUBSCRIPTION_ID with VM read access.

Import fetches existing VMs and updates matching inventory records. It does not create VMs or remove stale records. Enter Azure addresses manually at enrollment. Verify network access and IP ownership before every enrollment.

## Containers

Start with a dedicated Docker host with Git, BuildKit and free TCP ports 80 and 443. Point DNS at the host. Use **Containers → Application**, supply a public HTTPS Git URL or private GitHub HTTPS URL or Docker image, branch, DNS name, container port and health path. Supply one environment variable per line. Applications must listen on the container network interface. Docker builds use the repository root. Rust builds generate a multi-stage Dockerfile with Cargo caches and expect Cargo.lock and a binary matching the application name.

Select **deploy** to build or pull, run the inactive slot, check HTTP health and reload Caddy. Confirm TLS issuance independently. Rollback requires a previous container on that host. The next attempt replaces the inactive slot. Check logs in the UI, which polls the last 100 lines every four seconds. Use trusted sources, review image tags and test routing and recovery before production.

For GitHub push deployment, configure the displayed webhook URL, JSON content type, push events and the one-time secret. Serve the webhook over HTTPS. Signed pushes to the configured branch trigger a build of its current head. Manual and webhook deployments on the same host cannot overlap. Signed pushes queue behind active jobs.

## Host a model

Select **AI inference → Host model**. Choose Ollama or vLLM and provide a model identifier and an unused host port. The Docker container publishes to loopback. The gateway sends requests over SSH. vLLM requires a compatible NVIDIA GPU, drivers and container runtime. Check model access, licensing, download size and memory first. Model startup can take several minutes. Check Docker logs on the host if the model is unavailable. This release does not manage model deletion or storage cleanup.

Set up HTTPS for the console or use the [dedicated inference gateway example](../examples/Caddyfile). Set COOKIE_SECURE=true for an HTTPS dashboard. The API rejects HTTP. In the model card choose **Generate API token**, assign a consumer label and set the daily request limit, maximum output tokens per call and lifetime. Save the token immediately. Use the exact hosted model identifier.

```sh
curl https://inference.example.org/v1/chat/completions \
  -H "Authorization: Bearer $MODEL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"llama3.2:1b","messages":[{"role":"user","content":"Hello"}],"max_tokens":64}'
```

For streaming text chat, set `"stream":true`. The HTTPS playground compares up to two models on one prompt. Use the matching API token for each lane. Calls run independently. Sample comparison uses static examples and sends nothing. GPU readings come from the selected host's nvidia-smi and cover the entire device. Running container status does not guarantee model readiness.

New keys have fixed UTC minute and daily call limits and a monthly output budget. Legacy keys have no minute or monthly cap until replaced. The gateway reserves max_tokens before dispatch and releases unused output on successful completion when the model reports completion_tokens. Failures, missing usage and cancellations may consume the full reservation. Input tokens are excluded from this budget. Accepted attempts count against the daily allowance even if the model fails. The day resets at UTC midnight. Lifetime token usage depends on the engine returning usage.total_tokens. It is informational, not a billing ledger. Revocation blocks subsequent calls.

## Encrypted backups

Configure BACKUP_KEY as 64 random hexadecimal characters. Keep it separate from the snapshot. Stop writers for a consistent pair of databases. Run from the project root.

```sh
npm run backup -- save console.dcbak
npm run backup -- restore console.dcbak recovered
```

The backup covers local inventory and agent database files only. The command stages SQLite copies in a temporary private directory and builds the archive in memory. Use an encrypted filesystem with enough space. Restore writes to a new directory and checks each database. Back up accounts, configuration, keys, evidence and certificates separately. Use native backups for SQL Server and databases running inside deployed applications.

## Reviewers and roles

**Users & roles** grants monitoring, container operations, inference administration and cloud inventory access independently. Direct grants apply across enrolled hosts. Use Server teams for individual host grants. Removing team membership does not cancel queued deployments or revoke issued API keys. **Reviewers** assigns local accounts by application scope and level. The default scope is Deployment. Deployment:sample overrides it for sample. Decisions already captured on submitted requests remain unchanged. Existing SQLite assignments migrate automatically. SQL Server operators should run migration 06 and enter assignments locally before accepting new requests.

## Operator setup

- Apply SQL Server migrations 07 and 08 after 06 before starting the updated console. SQLite upgrades at startup.
- For a private github.com HTTPS source, supply a fine-grained read-only token limited to that repository. The worker passes it to Git via SSH input. Use a trusted host. Redirects are disabled. Rotate by replacing the application configuration before the token expires.
- Run `node src/auth/totp.js enable USER` in a private interactive terminal using the console's working directory and keys. Enter the displayed setup key into a time-based authenticator and confirm. Wait for the next code to sign in. Console and approval sign-in both check codes. The server operator can recover access with `node src/auth/totp.js disable USER`. Either change invalidates previous sessions.
- Run `npm run backup -- schedule backup 24` as a separate supervised process for an immediate encrypted snapshot followed by a snapshot every 24 hours. Each snapshot is restored into a temporary directory and integrity checked. A failure exits the scheduler with an error. Use `npm run backup -- verify backup` for a single cycle. Set BACKUP_KEY, secure temporary storage, monitor free space and arrange retention. No snapshots are pruned automatically. Recover into a new directory, inspect it and switch over manually while the service is stopped.
