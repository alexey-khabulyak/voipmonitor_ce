#!/usr/bin/env bash
# Interactive first deployment from a trusted source tree. No unattended defaults for database writes.
set +x
set -euo pipefail
umask 077

fail() { printf 'Error: %s\n' "$*" >&2; exit 1; }

ask() {
  local prompt=$2 answer
  [[ -z "${3:-}" ]] || prompt+=" [$3]"
  printf '%s: ' "$prompt" >&2
  IFS= read -r answer || fail 'Input closed.'
  answer=${answer:-${3:-}}
  [[ ! $answer =~ [[:cntrl:]] ]] || fail 'Invalid control character.'
  printf -v "$1" '%s' "$answer"
}

secret() {
  local answer
  printf '%s: ' "$2" >&2
  IFS= read -rs answer || fail 'Input closed.'
  printf '\n' >&2
  [[ -n $answer && ! $answer =~ [[:cntrl:]] ]] || fail 'Expected a non-empty single line.'
  printf -v "$1" '%s' "$answer"
}

confirm() {
  local reply
  ask reply "$1 (yes/no)" no
  [[ $reply == yes ]] || fail 'Cancelled.'
}

choose_runtime() {
  ask deployment 'Deployment (systemd/docker)' systemd
  case "$deployment" in
    systemd) ;;
    docker)
      [[ -f Dockerfile && -f .dockerignore && -f compose.yaml ]] || fail 'Missing Docker build files.'
      printf '%s\n' 'Docker Compose will use the local Linux engine and host networking.'
      ;;
    *) fail 'Choose systemd or docker.' ;;
  esac
}

check_port() {
  [[ $1 =~ ^[1-9][0-9]{0,4}$ && $1 -le 65535 ]] || fail 'Invalid TCP port.'
}

# Node parseEnv and systemd EnvironmentFile must see the same literal value.
setting() {
  if [[ $2 != *"'"* ]]; then
    printf "%s='%s'\n" "$1" "$2"
  elif [[ $2 != *'"'* && $2 != *'\'* ]]; then
    printf '%s="%s"\n' "$1" "$2"
  else
    fail "Cannot safely quote $1 for both systemd and Node. Use the manual setup."
  fi
}

database_env() {
  setting NITRO_HOST "$listen_host"
  setting VOIPUI_AUTH_SOURCE voipmonitor
  setting NUXT_DB_HOST "$db_host"
  setting NUXT_DB_PORT "$db_port"
  setting NUXT_DB_NAME "$db_name"
  setting NUXT_DB_USER "$db_user"
  setting NUXT_DB_PASSWORD "$db_password"
  setting NUXT_DB_TLS "$tls"
  if [[ $tls == disabled ]]; then setting NUXT_DB_ALLOW_PUBLIC_KEY_RETRIEVAL true; fi
  if [[ -n $ca ]]; then setting NUXT_DB_CA "$1"; fi
  setting NUXT_PUBLIC_SENSOR_TIMEZONE "$zone"
  if [[ -n $site ]]; then
    setting NUXT_SITE_HOST "$site"
    setting NUXT_TRUSTED_PROXY 127.0.0.1
  fi
}

questions() {
  printf '%s\n' '1) Existing GUI database (read-only check)' \
    '2) Fresh sensor database (create GUI tables and administrator)' \
    '3) Resume an interrupted fresh installation (empty GUI tables only)'
  ask mode 'Select 1, 2 or 3'
  case "$mode" in 1|2|3) ;; *) fail 'Unknown installation mode.' ;; esac
  printf '%s\n' 'Use the sensor database. Fresh and Resume support MySQL 8.x and MariaDB 10.11 or later.'
  ask db_host 'MySQL or MariaDB host' 127.0.0.1
  [[ $db_host =~ ^[a-zA-Z0-9._:-]+$ ]] || fail 'Expected a hostname or IP address.'
  ask db_port 'Database port' 3306
  check_port "$db_port"
  ask db_name 'Sensor database' voipmonitor
  [[ $db_name =~ ^[a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63}$ ]] || fail 'Invalid database name.'
  ask tls 'Database TLS (disabled, verify-ca, verify-identity, system)' disabled
  ca=''
  case "$tls" in
    verify-ca|verify-identity)
      ask ca 'Absolute path to the database CA certificate (PEM)'
      [[ $ca == /* && -f $ca && -s $ca ]] || fail 'CA file not found.' ;;
    system) ;;
    disabled)
      printf '%s\n' 'Use only on a trusted network. Traffic will be unencrypted.' \
        'An attacker who substitutes the MySQL RSA public key can recover the password.'
      confirm 'Connect without TLS and allow MySQL server public key retrieval?' ;;
    *) fail 'Unknown database TLS mode.' ;;
  esac
  if [[ $tls == system || $tls == verify-identity ]]; then
    [[ $db_host != *:* && ! $db_host =~ ^[0-9.]+$ ]] || fail 'Use the DNS name on the database certificate.'
  fi
  ask zone 'Sensor time zone (IANA)' UTC
  [[ $zone =~ ^[a-zA-Z0-9_+/-]+$ ]] || fail 'Invalid time zone.'
  if [[ $mode != 1 ]]; then
    printf '%s\n' 'The same database account will install and run the Web UI.' \
      'Setup needs SELECT, CREATE, REFERENCES, INSERT and permission to use SELECT FOR UPDATE on users. See README.md.'
  fi
  ask db_user 'Database user' webui
  secret db_password 'Database password'
  if [[ $mode != 1 ]]; then
    ask admin 'First Web UI administrator' admin
    secret admin_password 'First administrator password (12-128 characters)'
    local repeat
    secret repeat 'Repeat administrator password'
    [[ $repeat == "$admin_password" && ${#admin_password} -ge 12 && ${#admin_password} -le 128 ]] ||
      fail 'Administrator passwords must match and be 12-128 characters.'
  fi
  ask site 'Public DNS name for an existing local HTTPS proxy (Enter for direct HTTP)'
  [[ -z $site || $site =~ ^[a-z0-9][a-z0-9.-]*[a-z0-9]$ ]] || fail 'Enter the hostname without a scheme, port or path.'
  listen_host=127.0.0.1
  if [[ -z $site ]]; then
    ask listen_host 'Web UI listen IPv4 (0.0.0.0 for all interfaces, 127.0.0.1 for local only)' 0.0.0.0
    local octet='(0|[1-9][0-9]?|1[0-9]{2}|2[0-4][0-9]|25[0-5])'
    [[ $listen_host =~ ^$octet(\.$octet){3}$ ]] || fail 'Expected an IPv4 address.'
  fi
  probe_host=$listen_host
  if [[ $listen_host == 0.0.0.0 ]]; then probe_host=127.0.0.1; fi
}

check_target() {
  local path
  for path in "$cfg" "$app/current" "$unit" "$unit.d"; do
    [[ ! -e $path && ! -L $path ]] || fail "$path already exists. Use the manual instructions to preserve this installation."
  done
  [[ ! -L $app ]] || fail 'Unexpected application directory link.'
  if systemctl cat voipmonitor-ce.service >/dev/null 2>&1; then fail 'Web UI service already installed.'; fi
}

node_ready() {
  [[ -x /usr/bin/node && -x /usr/bin/npm ]] && [[ $(/usr/bin/node -v) == v24.* ]]
}

prepare_node() {
  if node_ready; then return; fi
  confirm 'Install system Node.js 24 and npm from the NodeSource APT repository? This may replace an older Node.js package.'
  apt-get update
  apt-get install -y --no-remove ca-certificates curl gpg
  local key=/etc/apt/keyrings/voipui-nodesource.gpg repo=/etc/apt/sources.list.d/voipui-nodesource.list
  if ! grep -qs 'deb.nodesource.com/node_24.x' /etc/apt/sources.list.d/*; then
    [[ ! -e $key && ! -e $repo ]] || fail 'Check the existing NodeSource APT configuration.'
    curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --batch --dearmor > "$work/key.gpg"
    install -m 0644 "$work/key.gpg" "$key"
    printf 'deb [arch=amd64 signed-by=%s] https://deb.nodesource.com/node_24.x nodistro main\n' "$key" > "$work/node.list"
    install -m 0644 "$work/node.list" "$repo"
    apt-get update
  fi
  apt-get install -y --no-remove 'nodejs=24.*'
  node_ready || fail 'Expected /usr/bin/node 24 and /usr/bin/npm.'
}

as_service() {
  if [[ ${deployment:-systemd} == docker ]]; then
    docker run --rm -i --network host --read-only --cap-drop ALL --security-opt no-new-privileges \
      --user "10001:$voipui_gid" --mount "type=bind,src=$secrets,dst=$secrets,readonly" \
      "$setup_image" "$@"
    return
  fi
  (cd "$work/src" && runuser -u voipui -- env -i HOME="$work/home" PATH=/usr/bin:/bin \
    LANG=C.UTF-8 NUXT_TELEMETRY_DISABLED=1 "$@")
}

compose() {
  docker compose -p voipmonitor-ce --env-file "$work/compose.env" -f compose.yaml "$@"
}

check_compose_target() {
  local containers
  containers=$(docker ps -aq --filter label=com.docker.compose.project=voipmonitor-ce)
  [[ -z $containers ]] || fail 'A voipmonitor-ce Compose deployment already exists, possibly stopped.'
}

build_docker() {
  unset DOCKER_CONTEXT VOIPUI_GID VOIPUI_CONFIG_DIR
  export DOCKER_HOST=unix:///var/run/docker.sock
  if ! command -v docker >/dev/null; then
    confirm 'Install and start Debian Docker Engine, Buildx and Compose? Docker can change host networking and firewall rules.'
    apt-get update
    apt-get install -y --no-remove docker.io docker-cli docker-buildx docker-compose
    systemctl enable --now docker.service
  fi
  docker info >/dev/null || fail 'Start the local Docker Engine before installation.'
  docker compose version || fail 'Docker Compose v2 or newer is required.'
  docker buildx version || fail 'Docker Buildx is required.'
  check_compose_target
  if ! getent group voipui >/dev/null; then groupadd --system voipui; fi
  voipui_gid=$(getent group voipui | cut -d: -f3)
  [[ $voipui_gid =~ ^[1-9][0-9]*$ ]] || fail 'Expected a dedicated voipui group.'
  chgrp voipui "$secrets"
  chmod 0710 "$secrets"
  printf 'VOIPUI_GID=%s\n' "$voipui_gid" > "$work/compose.env"
  compose config --quiet
  docker buildx build --load --target setup --iidfile "$work/setup.id" .
  setup_image=$(< "$work/setup.id")
  compose build webui
}

build_ui() {
  if ! id voipui >/dev/null 2>&1; then
    useradd --system --user-group --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin voipui
  fi
  [[ $(id -u voipui) != 0 && $(id -gn voipui) == voipui && $(getent passwd voipui | cut -d: -f7) == /usr/sbin/nologin ]] ||
    fail 'Expected a dedicated voipui system account with the voipui group and /usr/sbin/nologin.'
  chgrp voipui "$work" "$secrets"
  chmod 0710 "$work" "$secrets"
  install -d -o voipui -g voipui -m 0700 "$work/src" "$work/home"
  # Only build inputs, never the operator's .env, Git history or npm configuration.
  tar -cf - app public server shared ops tests package.json package-lock.json nuxt.config.ts tsconfig.json |
    as_service tar -xf - --no-same-owner
  as_service npm ci --include=dev --no-audit --no-fund </dev/null
  as_service npm run build </dev/null
  [[ -f "$work/src/.output/server/index.mjs" && -f "$work/src/.output/ops/media/main.ts" ]] ||
    fail 'Incomplete build.'
}

stage_settings() {
  if [[ -n $ca ]]; then
    install -m 0640 "$ca" "$secrets/mysql-ca.pem"
    chgrp voipui "$secrets/mysql-ca.pem"
  fi
  database_env "$secrets/mysql-ca.pem" > "$secrets/check.env"
  database_env "$cfg/mysql-ca.pem" > "$secrets/database.env"
  unset db_password
  chgrp voipui "$secrets/check.env"
  chmod 0640 "$secrets/check.env"
  if [[ $mode != 1 ]]; then
    printf '%s\n' "$admin_password" > "$secrets/admin-password"
    unset admin_password
    chgrp voipui "$secrets/admin-password"
    chmod 0640 "$secrets/admin-password"
  fi
  as_service node --input-type=module -e '
    try { new Intl.DateTimeFormat("en", {timeZone: process.argv[1]}) }
    catch { console.error("Unknown sensor time zone."); process.exit(1) }
  ' "$zone" </dev/null || fail 'Check the sensor time zone.'
}

confirm_installation() {
  printf 'Web UI will listen on %s:3100.\n' "$listen_host"
  if [[ -z $site && $listen_host != 127.* ]]; then
    printf '%s\n' 'HTTP is unencrypted. Restrict access to trusted clients.'
  fi
  printf '%s, mode %s. Database %s:%s/%s (TLS=%s). Configuration in %s.\n' "$deployment" "$mode" "$db_host" "$db_port" "$db_name" "$tls" "$cfg"
  if [[ $mode == 1 ]]; then
    confirm 'Build and install the Web UI on this machine?'
  else
    printf '%s\n' 'Back up the selected database before continuing.'
    confirm 'Install the Web UI and create the missing GUI tables and first administrator in this database?'
  fi
}

run_database() {
  local -a options=()
  if [[ $mode != 1 ]]; then
    if [[ $mode == 3 ]]; then options+=(--resume); fi
    # Exit 1 is expected for a reachable sensor-only database. Connection errors return 2.
    as_service node ops/gui-database.ts check --config "$secrets/check.env" </dev/null >/dev/null ||
      [[ $? == 1 ]] || fail 'Database connection failed. No migration attempted.'
    as_service node ops/gui-database.ts install --config "$secrets/check.env" \
      --database "$db_name" --admin "$admin" --password-file "$secrets/admin-password" "${options[@]}" </dev/null
    rm -- "$secrets/admin-password"
    printf '%s\n' 'GUI installed. If a later step fails, retry with option 1 (existing GUI).'
  fi
  as_service node ops/gui-database.ts check --config "$secrets/check.env" </dev/null ||
    fail 'Runtime database check failed. Review the report and database permissions.'
  if [[ $mode == 1 ]]; then
    confirm 'Have you verified an administrator account and stopped the previous GUI and its scheduler?'
  fi
}

publish_settings() {
  mkdir "$cfg"
  created_config=yes
  chgrp voipui "$cfg"
  chmod 0750 "$cfg"
  if [[ $deployment == docker ]]; then
    install -g voipui -m 0640 "$secrets/database.env" "$cfg/"
    install -m 0600 "$work/compose.env" "$cfg/"
  else
    install -m 0600 "$secrets/database.env" "$cfg/"
  fi
  if [[ -n $ca ]]; then install -g voipui -m 0640 "$secrets/mysql-ca.pem" "$cfg/"; fi
}

publish_systemd() {
  if [[ ! -d $app ]]; then install -d -m 0755 "$app"; fi
  mkdir "$app/current"
  created_app=yes
  cp -R --no-preserve=ownership "$work/src/.output/." "$app/current/"
  chgrp -R voipui "$app/current"
  chmod -R u=rwX,g=rX,o= "$app/current"
  install -m 0644 ops/voipmonitor-ce.service "$unit"
  created_unit=yes
  systemctl daemon-reload
  systemctl start voipmonitor-ce.service
  as_service node --input-type=module -e '
    const host = process.argv[1]
    const url = "http://"+process.argv[2]+":3100/"
    const headers = host ? {host, "x-forwarded-proto":"https"} : {}
    const {get} = await import("node:http")
    let result
    for (let i=0;i<30;i++) {
      result=await new Promise(resolve=>{
        get(url, {headers,timeout:1000}, r=>{
          r.resume()
          resolve("HTTP "+r.statusCode)
        }).on("timeout",function(){resolve("timeout");this.destroy()})
          .on("error",error=>resolve(error.code || "connection failed"))
      })
      if(result==="HTTP 200") process.exit(0)
      await new Promise(resolve=>setTimeout(resolve,500))
    }
    console.error("GET "+url+" failed ("+result+"). Check the service and listen address.")
    process.exit(1)
  ' "$site" "$probe_host" || fail 'HTTP startup check failed. Run journalctl -u voipmonitor-ce.service'
  systemctl is-active --quiet voipmonitor-ce.service
  systemctl enable voipmonitor-ce.service
}

publish() {
  check_target
  publish_settings
  if [[ $deployment == docker ]]; then
    check_compose_target
    created_compose=yes
    compose up -d --no-build --pull never --wait --wait-timeout 90 webui
  else
    publish_systemd
  fi
  published=yes
  if [[ -n $site ]]; then
    printf 'Web UI ready on loopback. Verify your HTTPS proxy at https://%s/\n' "$site"
  elif [[ $listen_host == 0.0.0.0 ]]; then
    printf '%s\n' 'Web UI ready on all IPv4 interfaces. Open http://<server-ip>:3100/'
  else
    printf 'Web UI ready at http://%s:3100/\n' "$listen_host"
  fi
}

cleanup() {
  set +e
  if [[ ${published:-} != yes ]]; then
    if [[ ${created_compose:-} == yes ]]; then compose down; fi
    if [[ ${created_unit:-} == yes ]]; then
      systemctl disable --now voipmonitor-ce.service
      rm -f -- "$unit"
      systemctl daemon-reload
    fi
    if [[ ${created_app:-} == yes ]]; then rm -rf -- "$app/current"; fi
    if [[ ${created_config:-} == yes ]]; then
      rm -f -- "$cfg/database.env" "$cfg/mysql-ca.pem" "$cfg/compose.env"
      rmdir -- "$cfg"
    fi
  fi
  if [[ -n ${secrets:-} ]]; then rm -rf -- "$secrets"; fi
  if [[ -n ${work:-} ]]; then rm -rf -- "$work"; fi
}

main() {
  [[ $# == 0 && -t 0 ]] || fail 'Run interactively as root with bash install.sh.'
  [[ $EUID == 0 ]] || fail 'Run as root or use sudo bash install.sh.'
  export PATH=/usr/sbin:/usr/bin:/sbin:/bin
  cd -- "$(dirname -- "$0")"
  [[ -f ops/gui-database.ts && -f ops/voipmonitor-ce.service && -f package-lock.json ]] || fail 'Incomplete checkout.'
  [[ -f /etc/debian_version && $(< /etc/debian_version) == 13* && $(dpkg --print-architecture) == amd64 &&
     -d /run/systemd/system ]] || fail 'Expected Debian 13 amd64 with systemd.'
  cfg=/etc/voipmonitor-ce
  app=/opt/voipmonitor-ce
  unit=/etc/systemd/system/voipmonitor-ce.service
  created_unit=no created_config=no created_app=no created_compose=no published=no secrets='' work=''
  exec 9>/run/voipmonitor-ce-install.lock
  flock -n 9 || fail 'Another installation is running.'
  check_target
  printf '%s\n' 'VoIPmonitor WebUI Community Edition'
  choose_runtime
  questions
  if (exec 3<>"/dev/tcp/$probe_host/3100") 2>/dev/null; then fail 'Port 3100 is already in use.'; fi
  confirm_installation
  trap cleanup EXIT
  trap 'exit 130' INT TERM HUP
  work=$(mktemp -d /var/tmp/voipui-build.XXXXXXXX)
  secrets=$(mktemp -d /run/voipui-install.XXXXXXXX)
  if [[ $deployment == docker ]]; then
    build_docker
  else
    prepare_node
    build_ui
  fi
  stage_settings
  run_database
  publish
}

if [[ ${BASH_SOURCE[0]} == "$0" ]]; then main "$@"; fi
