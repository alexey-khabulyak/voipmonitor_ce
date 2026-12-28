# VoIPmonitor WebUI Community Edition

A free, independent web interface for VoIPmonitor. Search call detail records (CDRs), inspect SIP flows and RTP quality, review registrations, listen to recordings and monitor active calls. The interface is available in English and Russian.

**No commercial GUI license, activation key or subscription is required.** Community Edition imposes no license-based limit on concurrent calls. It uses the VoIPmonitor sensor, MySQL or MariaDB, and the sensor's Manager API. This repository provides the Web UI and its server API. Manage packet capture, SIP routing, sensor services and firewall rules separately.

![VoIPmonitor dashboard showing call volume, SIP responses, RTP quality and timing percentiles](docs/screenshots/dashboard.png)

*Dashboard showing 24 hours of simulated call traffic. All IP addresses are examples.*

## Before you install the Web UI

**Install and start the [VoIPmonitor sensor](https://www.voipmonitor.org/download) first.** Configure it to use **MySQL 8.x** or **MariaDB 10.11 or later** and wait for it to create its tables. Only then install the Web UI and connect it to the **same database**. The Web UI installer cannot initialize an empty database.

The installer detects the database engine automatically. After sign-in, **Tools → Diagnostics** shows the engine, version and TLS status when the database check succeeds. Both engines use the same `NUXT_DB_*` settings, port 3306 by default, and the same GUI migration. No driver selection or database conversion is needed. The integration tests cover MySQL 8.0 and MariaDB 10.11, 11.4 and 11.8.

If you are replacing the legacy Web UI, keep your existing sensor and database. Choose **1. Existing GUI** to check the schema and permissions without applying a migration. This check uses the tables it finds and does not apply the version restriction used by Fresh and Resume.

## Interactive installation on Debian 13

On a new Debian 13 amd64 Web UI host with systemd, open a trusted checkout of this repository and run the [installer](install.sh) as root.

```bash
bash install.sh
```

Choose `systemd` (default) or [`docker`](#docker-compose). Both use the same prompts and the existing sensor database. Back up the database and prepare one database account with the [required grants](#configure-the-web-ui). The installer asks for its credentials once and uses them for installation, checks and normal operation. It leaves database grants, sensor configuration and nginx unchanged.

| Choice | When to use it | Database changes |
| --- | --- | --- |
| 1. Existing GUI | Replace the legacy Web UI or retry a deployment after successful migration | Read-only compatibility check. Verify administrator access and stop the old GUI and its scheduler before confirming the switch. |
| 2. Fresh | The sensor has created its tables in this database. An empty database is not ready. | Choose the first Web UI administrator's login and password. Confirm installation to create 143 GUI tables and the administrator in the selected database. |
| 3. Resume | A fresh migration stopped before creating the administrator | Continue only if the existing GUI tables form an empty, matching prefix of the migration. |

**After clearing the database**, start the sensor against that same database and wait for initialization to finish. Run `SHOW TABLES;` as the Web UI account. Check for `sensors`, `cdr`, `cdr_next`, `cdr_ua`, `cdr_sip_response` and the four `filter_*` tables before choosing **2. Fresh**. If tables are missing, check the selected database and read permissions. You can install with zero calls.

Enter the database host, port, name, TLS mode, sensor time zone and credentials. Passwords are hidden. Review the target database and TLS mode before confirming installation. The installer uses the same database for checks, migrations and the running Web UI. `TLS=disabled` means the database connection is unencrypted.

If the database returns `ER_ACCESS_DENIED_ERROR`, check the database username, password and whether the account accepts connections from the Web UI host. The first Web UI administrator's credentials are separate.

| Database TLS mode | CA file | Host |
| --- | --- | --- |
| `disabled` (default) | None. Confirm unencrypted traffic and RSA public key retrieval. | IP or DNS name |
| `verify-ca` | Supply the path to a PEM file | IP or DNS name |
| `verify-identity` | Supply the path to a PEM file | DNS name on the certificate |
| `system` | Uses Node's trusted certificates | DNS name on the certificate |

**Connecting without TLS.** On a trusted network, press Enter at the TLS prompt and confirm with `yes`. The installer saves both settings below for database checks, migrations and the running Web UI. For manual setup, put these lines in `database.env` and omit `NUXT_DB_CA`.

```dotenv
NUXT_DB_TLS=disabled
NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true
```

MariaDB users can keep the same settings. The public key retrieval option only applies when the authentication plugin requests a server key. MySQL 8 may request full authentication on first login or after its [authentication cache](https://dev.mysql.com/doc/refman/8.0/en/caching-sha2-pluggable-authentication.html) is cleared. Without explicit permission to retrieve the server key, this can produce `PUBLIC_KEY_RETRIEVAL_NOT_ALLOWED`. The option applies only to `disabled`. Database traffic remains unencrypted and anyone able to substitute the RSA key can recover the password. A server or account that requires TLS still needs a TLS mode.

For direct HTTP, leave the proxy hostname blank. At the **Web UI listen IPv4** prompt, press Enter to listen on all IPv4 interfaces (`0.0.0.0:3100`), enter a specific local IPv4 address, or enter `127.0.0.1` for local access only. Open `http://<server-ip>:3100/` using the server's actual address. Direct HTTP sends credentials and session cookies without encryption. Restrict port 3100 to trusted clients.

If you already have an [HTTPS proxy](#run-behind-https) on this host, enter its public hostname instead. The installer binds the backend to `127.0.0.1:3100` automatically. After signing in, [configure sensors in the Web UI](#connect-sensors-and-enable-live-features).

With `systemd`, the script offers to install Node.js 24 and npm through NodeSource APT if needed. It builds as the dedicated `voipui` account, checks database access, installs the build in `/opt/voipmonitor-ce/current`, writes private configuration to `/etc/voipmonitor-ce` and enables `voipmonitor-ce.service` after a successful local HTTP check.

To change the listen address later, edit `NITRO_HOST` in `/etc/voipmonitor-ce/database.env` and restart the service or container. **When upgrading**, set `NITRO_HOST=127.0.0.1` before starting if you want to keep a local-only installation. The installer leaves firewall rules unchanged. If startup fails, run `journalctl -u voipmonitor-ce.service` and check the configured address and port.

The installer refuses to overwrite an existing Community Edition configuration, deployment or service. On failure it removes temporary credentials and any incomplete Web UI deployment it created. System packages, the service account and committed database changes remain. If the GUI tables and administrator were already created, retry with option 1. Use the manual instructions below for custom paths or an existing deployment.

## Docker Compose

For a first deployment on Debian 13 amd64, run `bash install.sh` as root and select `docker`. The installer uses the local Docker Engine, Buildx and Compose v2 or newer. If Docker is absent, it asks before installing and starting the Debian packages. Starting Docker can change host networking and firewall rules. Node.js and npm run inside Docker.

The [Dockerfile](Dockerfile) provides a separate setup image for database checks and explicit installation. The [Compose service](compose.yaml) runs only the built Web UI. Starting or rebuilding it never applies migrations. Keep the existing sensor and database server running.

The container uses Linux host networking so that `127.0.0.1` reaches the host's database server and local reverse proxy. It uses the same listen address and port as the systemd installation. Skip the systemd unit when using Docker.

The installer mounts `/etc/voipmonitor-ce` read-only. Keep `database.env` and any database CA file readable by the dedicated `voipui` group (mode `0640`). The generated `compose.env` contains the numeric group ID. User settings and sensor configuration live in MySQL. The container needs no writable data volume. Keep the source checkout for rebuilds.

Run these commands from the repository root as root to rebuild and start the container after updating the source. The installer already does this on first deployment.

```bash
docker compose --env-file /etc/voipmonitor-ce/compose.env up -d --build --wait
docker compose --env-file /etc/voipmonitor-ce/compose.env ps
docker compose --env-file /etc/voipmonitor-ce/compose.env logs --tail 100 webui
```

After changing credentials, run `docker compose --env-file /etc/voipmonitor-ce/compose.env restart webui`. To stop and remove the container, use `docker compose --env-file /etc/voipmonitor-ce/compose.env down`.

## Choose a manual installation path

Both paths use **one MySQL or MariaDB database** shared with the sensor. `VOIPUI_AUTH_SOURCE=voipmonitor` is the only supported sign-in mode and the default. WebUI reads users and groups from this database. Use the same database account for all features. There is no separate account file or automatic import from older WebUI stores.

| What you have | What to do after [preparation](#prepare-the-web-ui) |
| --- | --- |
| A new system or a database with sensor tables only | [Fresh installation](#fresh-installation) adds the GUI tables and the first administrator. |
| A working legacy VoIPmonitor Web UI with existing users | [Replace the legacy Web UI](#replace-the-legacy-web-ui) checks the existing database and reuses its accounts and settings. Skip installation SQL. |

If you are unsure which tables exist, have the database administrator check first. A failed connection or missing permissions can make existing tables appear absent.

## Prepare the Web UI

Use Linux x86-64 with glibc, Bash, Node.js 24 and npm. The build includes native dependencies for media processing and report rendering. If Node.js 24 and npm are already available, skip to [Build the Web UI](#build-the-web-ui).

### Install Node.js 24 on Debian 13

The [Debian 13 package](https://packages.debian.org/trixie/nodejs) provides Node.js 20. On the Web UI host, run the following as root to add the [NodeSource 24.x APT repository](https://github.com/nodesource/distributions) and install Node.js with npm. Review the downloaded setup script before running it.

```bash
apt-get update
apt-get install -y ca-certificates curl
curl -fsSL https://deb.nodesource.com/setup_24.x -o /root/nodesource-setup-24.sh
cat /root/nodesource-setup-24.sh
```

```bash
bash /root/nodesource-setup-24.sh
apt-get install -y nodejs
/usr/bin/node --version
npm --version
```

Expect `v24.x.x` and an npm version number. The [systemd unit](ops/voipmonitor-ce.service) uses `/usr/bin/node`.

### Build the Web UI

Switch back to your regular build account. Run the following commands from the repository root and keep the same Bash session for the database steps. Check that `node --version` also reports Node.js 24 for this account.

```bash
node --version
npm ci --include=dev
npm run build
```

### Configure the Web UI

The database checks, foreground server and [systemd unit](ops/voipmonitor-ce.service) all use `/etc/voipmonitor-ce/database.env`. Run these commands as the account that will perform the installation. Use `sudo` only to create the system directory and the initial file. The file is private to the installation account and an existing configuration is preserved.

```bash
cfg=/etc/voipmonitor-ce
if [ ! -d "$cfg" ]; then
  sudo install -d -o root -g root -m 0755 "$cfg"
fi
if [ -x "$cfg" ] && [ ! -e "$cfg/database.env" ] && [ ! -L "$cfg/database.env" ]; then
  sudo install -o "$(id -un)" -m 0600 .env.example "$cfg/database.env"
fi
```

Edit `$cfg/database.env`. Use one dedicated database account for setup and normal operation. Replace the sample host, credentials and database name with your own. If you reuse an existing file, ensure the Linux user running the installation can read it. Keep secrets private. The system service manager reads the file before starting the Web UI as `voipui`.

**Upgrading an existing configuration?** If `NUXT_DB_TLS` is absent, database traffic is now unencrypted. To keep certificate verification, set `NUXT_DB_TLS=verify-ca` or `NUXT_DB_TLS=verify-identity` explicitly. Setting `NUXT_DB_CA` alone does not enable TLS.

```dotenv
VOIPUI_AUTH_SOURCE=voipmonitor
NITRO_HOST=0.0.0.0
NUXT_DB_HOST=mysql.example.org
NUXT_DB_PORT=3306
NUXT_DB_NAME=voipmonitor
NUXT_DB_USER=webui
NUXT_DB_PASSWORD="replace-with-the-runtime-password"
NUXT_DB_TLS=disabled
# Enable only on a trusted network if MySQL requires full authentication.
# NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true
NUXT_PUBLIC_SENSOR_TIMEZONE=UTC
```

- Set `NUXT_PUBLIC_SENSOR_TIMEZONE` to the IANA time zone the sensor uses for `DATETIME` values. The display uses the browser time zone until the user chooses another one.
- Use a DNS name matching the database certificate with `verify-identity`. Make the CA certificate readable by both the installation account and `voipui`. For a certificate trusted by Node.js, use `system` and omit the CA path. `verify-ca` checks the certificate chain only.
- Grant the Web UI account `SELECT` on the sensor and GUI tables it reads. Login policies may also require writes to `users`, `users_history` and `audit_log`. Grant writes for the features you enable, such as user administration, notes and reports.
- CDR deletion requires the GUI delete permission and a non-root database account with `DELETE` on `cdr` and the affected child tables. Leave those grants out to prevent deletion. A selection containing a call with a GUI note is rejected in full. This operation does not remove recordings or PCAP files.
- For a fresh installation or resume, the same account also needs `CREATE` and `REFERENCES` on the selected database and permission to `INSERT` the first row into `users`. The installer checks for existing accounts with [`SELECT ... FOR UPDATE`](https://dev.mysql.com/doc/refman/8.0/en/innodb-locking-reads.html). If the account lacks both `UPDATE` and `DELETE` on `users`, grant `LOCK TABLES` on the selected database during setup. You can revoke setup-only privileges afterwards. The installer does not change grants.
- Keep the source checkout and dependencies available for the database commands. Starting the server or building the app never runs the GUI installer.

See [.env.example](.env.example) for optional settings.

## Fresh installation

1. Install and start the [VoIPmonitor sensor](https://www.voipmonitor.org/download) with MySQL 8.x or MariaDB 10.11 or later. Wait for the sensor to create its tables, including `cdr`, `cdr_next`, `sensors` and the capture filter tables. The installer expects the stock `sensors.id_sensor` primary key. Back up the database.
2. Verify the [database grants](#configure-the-web-ui) for the account in `$cfg/database.env`. Choose a Web UI administrator password of 12–128 characters and enter it at the prompt. Keep this shell open through the installation.

```bash
umask 077
setup_dir=$(mktemp -d)
read -r -s -p 'First Web UI administrator password: ' admin_password
printf '\n'
printf '%s\n' "$admin_password" > "${setup_dir:?}/admin-password"
unset admin_password
```

3. Run the [installer](ops/gui-database.ts) manually. Replace `voipmonitor` after `--database` if you changed `NUXT_DB_NAME`. It must match exactly.

```bash
npm run db:install -- --config "$cfg/database.env" \
  --database voipmonitor --admin admin \
  --password-file "$setup_dir/admin-password"
npm run db:check -- --config "$cfg/database.env"
```

The [migration](ops/migrations/001-gui.sql) creates 143 GUI tables and the installer creates one administrator. The sensor schema stays intact. The installer does not populate vendor reference data.

After a successful check, remove the temporary administrator password file and its directory. Continue to [start the Web UI](#start-the-web-ui).

```bash
rm -- "${setup_dir:?}/admin-password"
rmdir -- "$setup_dir"
unset setup_dir
```

**Interrupted installation.** Both engines commit each table separately. Correct the error and repeat the same installer command with `--resume` only for this interrupted installation. It accepts a matching sequence of empty tables. If the check fails, inspect the database and backup before proceeding. Never run the SQL file directly.

## Replace the legacy Web UI

**Skip `db:install` and `--resume`.** Use the database that already contains the sensor tables and the legacy GUI's users, groups and settings.

We tested this switch with VoIPmonitor GUI 2026.9.2.901, sensor 2026.11.0 and MariaDB 11.8.9. Three accounts created in the legacy GUI retained their passwords and access restrictions in Community Edition. The test used synthetic traffic.

**If the legacy GUI signs you in automatically**, check that you have a saved administrator account. A fresh legacy installation can open the dashboard with an empty `users` table. If the check reports `No GUI profiles`, create an administrator in the legacy GUI, sign out, sign in with that account and repeat the check.

1. With the old GUI still running, run the read-only compatibility check.

```bash
npm run db:check -- --config "$cfg/database.env"
```

2. Review `issues` and `summary.admins`. The check inspects schema, grants and account policies. It does not test passwords or guarantee support for every custom integration. Verify that you have a working administrator login and a current backup.
3. Stop the legacy Web UI, its scheduler and any running GUI cron jobs. Keep the database and the sensors running. Avoid running two schedulers against the same database.
4. [Start Community Edition](#start-the-web-ui). Sign in with an existing administrator account, then check an operator account with restricted access. Verify the CDR time range, registrations, permissions, recordings and any scheduled jobs you rely on before routing users to the new UI.

**Rollback.** Stop Community Edition and its scheduled jobs before restarting the legacy GUI and its scheduler. Restore the previous proxy route. Changes saved in the shared database remain visible after switching back.

## Start the Web UI

Check the exit status of `db:check` first. Code `0` means the preflight passed. `No CDR` is expected before the first call. Code `1` indicates compatibility issues. Code `2` indicates a configuration, connection or execution error. Resolve any errors before starting the service.

```bash
NITRO_PORT=3100 node --env-file="$cfg/database.env" .output/server/index.mjs
```

Open `http://<server-ip>:3100/` on a trusted network. For direct HTTP with a custom DNS name, set `NUXT_SITE_HOST` to that name without a scheme or port. For a fresh installation use the login supplied to `--admin`. For a replacement use your existing login and authenticator code if required. A user who must enable two-factor authentication is prompted to enroll at sign-in.

## Connect sensors and enable live features

Database access supplies call history. Live calls, recordings and PCAP downloads also require access to the sensor's Manager API and the relevant user permissions.

1. Sign in as an administrator and open **Sensors**. Existing entries in `sensors` appear automatically. Add or edit the sensor using its `id_sensor` from `voipmonitor.conf`, a name, the Manager IPv4 address or DNS name and TCP port (usually `5029`).
2. Allow Manager connections only from the Web UI server. For Docker, use an address reachable from the container. Restrict outbound access to trusted sensor addresses and ports.
3. Save and check that the sensor comes online. The Web UI uses the shared AES key in the `system` table (`type = 'manager_key'`). If it is missing, saving an enabled sensor creates it. Existing keys are preserved. Sensors with explicitly configured AES credentials must match this shared key.

The database account needs `SELECT` on `sensors` and on `system` (columns `type`, `content`). For full sensor management, grant `INSERT`, `UPDATE` and `DELETE` on `sensors`. Initializing a missing key also requires `INSERT` on the `type` and `content` columns of `system`. You can revoke this last grant once the key exists.

The enable switch appears only when the existing schema has a `disable` column. Remove links to users, groups and other settings before deleting a sensor.

For calls without a sensor ID, the Web UI uses a valid unnumbered entry or, if none exists, the only registered sensor when enabled. An unknown positive ID never falls back to another sensor.

When upgrading an earlier Community Edition installation, stop and disable the previous service or take down its Compose project first. Preserve the existing configuration under `/etc/voipmonitor-ce`, deploy the build under `/opt/voipmonitor-ce/current` for systemd and reuse the database without running the initial migration. Then update the [systemd unit](ops/voipmonitor-ce.service) to remove its old Manager credential dependency. Check the addresses in **Sensors** before retiring any old local settings.

Live Sniffer is optional. Reserve one or two unused IDs in `VOIPUI_SNIFFER_UIDS`. Never reuse a legacy GUI user's ID. Starting a capture can create and clear the corresponding `livepacket_<UID>` table. Restrict its database grants to the reserved tables.

## Inspect SIP packets

Select a packet in **CDR → SIP Flow**, expand a row in **Live Sniffer** or **PCAP import**, or open **SIP packets** in a SIP message record. The viewer shows captured headers and bodies without redaction, including `P-Access-Network-Info`, custom headers, authentication data, DTMF in SIP INFO, SDP keys and MESSAGE text. Existing captures work without reprocessing.

Grant packet access only to trusted users. Number masking and user and group restrictions still apply. Shared call diagrams omit packet contents. Truncated captures can only show the data the sensor saved.

## Run behind HTTPS

Deploy the entire `.output` directory, including the media worker. Adapt the [systemd unit](ops/voipmonitor-ce.service) and [nginx configuration](ops/nginx/voipmonitor.conf) to your host. Replace the example hostname, origin pattern, certificate paths and client network. Keep the backend accessible only to your proxy.

Set `NUXT_SITE_HOST` to the public hostname without a scheme, port or path. Set `NUXT_TRUSTED_PROXY` to the direct proxy IP. The proxy must overwrite `X-Real-IP` with the client address, forward the original host and HTTPS scheme, and allow WebSocket upgrades on `/api/live`.

**Live audio, Live Sniffer capture and Live Sniffer PCAP downloads** require a trusted HTTPS proxy and the corresponding account permissions. WebUI applies no additional client subnet filter for these actions. Use the reverse proxy or firewall to restrict network access to the site.

For nginx on the same host, set the following in the service environment. Replace the example hostname with your own and restart the Web UI.

```dotenv
NITRO_HOST=127.0.0.1
NUXT_TRUSTED_PROXY=127.0.0.1
NUXT_SITE_HOST=voipmonitor.example.org
```

The sample service expects the contents of `.output` under `/opt/voipmonitor-ce/current`, a `voipui` service account, and the configuration under `/etc/voipmonitor-ce`. If you installed Node.js elsewhere, set `ExecStart` to the absolute path of a Node.js binary accessible to `voipui`. Adapt these paths and create the directories listed in the unit. Test the proxy configuration with `nginx -t` before reloading nginx.

After you install the adapted unit in `/etc/systemd/system/` and stop any foreground preview on the same port, run the following as an administrator.

```bash
systemctl daemon-reload
systemctl enable --now voipmonitor-ce.service
systemctl status voipmonitor-ce.service
```

## Local development

Copy [.env.example](.env.example) to an untracked `.env` and configure the database. Run `npm run dev` for the development server or `npm start` after building for a preview on port 3100. The preview listens on all IPv4 interfaces by default. Set `NITRO_HOST=127.0.0.1` in `.env` to keep it local. The preview connects directly to the configured database server and uses the sensors registered in the Web UI.

The only installation SQL is the [GUI migration](ops/migrations/001-gui.sql) for a fresh database. Use the existing GUI tables when replacing the legacy UI.

Both supported installation paths use the database account from `database.env`.

## Verify a source build

```bash
npm test
npm run typecheck
npm run build
```

To test both database engines, install Bash and Docker and pull the official images first. The tests use disposable containers, random credentials and synthetic data. They do not read your deployment configuration.

```bash
docker pull mysql:8.0
docker pull mariadb:10.11
docker pull mariadb:11.4
docker pull mariadb:11.8
npm run test:databases
```

To include HTTP, WebSocket and database TLS checks against the packaged Web UI, build both images and run the integration test for the target engine. Omit `--mariadb=11.8` for MySQL 8.0.

```bash
docker build --target setup -t voipmonitor-ce:setup .
docker build --target runtime -t voipmonitor-ce:local .
node tests/clean-install.integration.ts --docker --mariadb=11.8
```

## Support

If VoIPmonitor WebUI Community Edition helps you, you can support its development with a donation.

| Asset | Address |
| --- | --- |
| ETH (Ethereum) | `0x2C486ced8a60400eE04Eb5A9b28D450c28De6A3d` |
| USDT (TRC-20) | `TX7ExjCy9vEunGm1empCk71jvsUA4aMpF2` |
| BTC (Bitcoin) | `bc1qd4drn3gnetrg7urm0um8l3acypsvxnx8f4gc6y` |
