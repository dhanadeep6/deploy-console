# Linux, cloud and AI operations

Use an isolated staging network. The Linux workflows are an initial release. They use the existing Express console and can run alongside Windows inventory and agents. Use a single console process. Deployments run in-process and can be interrupted by restarts. Review [security guidance](../SECURITY.md).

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

Start with a dedicated Docker host with Git, BuildKit and free TCP ports 80 and 443. Point DNS at the host. Use **Containers → Application**, supply a public HTTPS Git URL or Docker image, branch, DNS name, container port and health path. Supply one environment variable per line. Applications must listen on the container network interface. Docker builds use the repository root. Rust builds generate a multi-stage Dockerfile with Cargo caches and expect Cargo.lock and a binary matching the application name.

Select **deploy** to build or pull, run the inactive slot, check HTTP health and reload Caddy. Confirm TLS issuance independently. Rollback requires a previous container on that host. The next attempt replaces the inactive slot. Check logs in the UI, which polls the last 100 lines every four seconds. Use trusted sources, review image tags and test routing and recovery before production.

For GitHub push deployment, configure the displayed webhook URL, JSON content type, push events and the one-time secret. Serve the webhook over HTTPS. Signed pushes to the configured branch trigger a build of its current head. Manual and webhook deployments on the same host cannot overlap. A busy host rejects the webhook and requires redelivery.

## Host a model

Select **AI inference → Host model**. Choose Ollama or vLLM and provide a model identifier and an unused host port. The Docker container publishes to loopback. The gateway sends requests over SSH. vLLM requires a compatible NVIDIA GPU, drivers and container runtime. Check model access, licensing, download size and memory first. Model startup can take several minutes. Check Docker logs on the host if the model is unavailable. This release does not manage model deletion or storage cleanup.

Set up HTTPS for the console or use the [dedicated inference gateway example](../examples/Caddyfile). Set COOKIE_SECURE=true for an HTTPS dashboard. The API rejects HTTP. In the model card choose **Generate API token**, assign a consumer label and set the daily request limit, maximum output tokens per call and lifetime. Save the token immediately. Use the exact hosted model identifier.

```sh
curl https://inference.example.org/v1/chat/completions \
  -H "Authorization: Bearer $MODEL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"model":"llama3.2:1b","messages":[{"role":"user","content":"Hello"}],"max_tokens":64}'
```

Only non-streaming text chat is supported. Accepted attempts count against the daily allowance even if the model fails. The day resets at UTC midnight. Lifetime token usage depends on the engine returning usage.total_tokens. It is informational, not a billing ledger. Revocation blocks subsequent calls.

## Encrypted backups

Configure BACKUP_KEY as 64 random hexadecimal characters. Keep it separate from the snapshot. Stop writers for a consistent pair of databases. Run from the project root.

```sh
npm run backup -- save console.dcbak
npm run backup -- restore console.dcbak recovered
```

The backup covers local inventory and agent database files only. The command stages SQLite copies in a temporary private directory and builds the archive in memory. Use an encrypted filesystem with enough space. Restore writes to a new directory and checks each database. Back up accounts, configuration, keys, evidence and certificates separately. Use native backups for SQL Server and databases running inside deployed applications.

## Reviewers and roles

**Users & roles** grants monitoring, container operations, inference administration and cloud inventory access independently. Permissions apply across enrolled hosts. **Reviewers** assigns local accounts by application scope and level. The default scope is Deployment. Deployment:sample overrides it for sample. Decisions already captured on submitted requests remain unchanged. Existing SQLite assignments migrate automatically. SQL Server operators should run migration 06 and enter assignments locally before accepting new requests.
