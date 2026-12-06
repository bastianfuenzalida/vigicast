#!/usr/bin/env bash
# VigiCast installer for Ubuntu 24.04 (run from the repo: sudo ./deploy/install.sh)
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
ENV_FILE="$DEPLOY_DIR/.env"
# shellcheck source=env-sync.sh
. "$DEPLOY_DIR/env-sync.sh"

c_info() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
c_warn() { printf '\033[1;33m!!\033[0m %s\n' "$*"; }

if [[ $EUID -ne 0 ]]; then
  echo "Ejecuta como root: sudo $0" >&2
  exit 1
fi

# ------------------------------------------------------------------ Docker
if ! command -v docker >/dev/null 2>&1; then
  c_info "Instalando Docker Engine (repositorio oficial)…"
  apt-get update -y
  apt-get install -y ca-certificates curl gnupg
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    >/etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
  systemctl enable --now docker
else
  c_info "Docker ya está instalado ($(docker --version))"
fi

# Let the invoking user run "docker compose" (and deploy/update.sh) without sudo.
TARGET_USER="${SUDO_USER:-}"
GROUP_ADDED=0
if [[ -n "$TARGET_USER" && "$TARGET_USER" != "root" ]]; then
  if id -nG "$TARGET_USER" | tr ' ' '\n' | grep -qx docker; then
    c_info "El usuario $TARGET_USER ya está en el grupo docker"
  else
    usermod -aG docker "$TARGET_USER"
    GROUP_ADDED=1
    c_info "Usuario $TARGET_USER agregado al grupo docker"
  fi
fi

# ------------------------------------------------------------------ .env
ask() { # ask VAR "Pregunta" default
  local __var=$1 __q=$2 __def=${3:-} __ans
  read -r -p "$__q [${__def}]: " __ans || true
  printf -v "$__var" '%s' "${__ans:-$__def}"
}

if [[ -f "$ENV_FILE" ]]; then
  c_info "Usando configuración existente en $ENV_FILE"
  sync_env "$ENV_FILE" "$REPO_DIR/.env.example"
else
  c_info "Configuración inicial"
  ask HTTP_PORT "Puerto HTTP" "80"
  ask DOMAIN "Dominio para HTTPS automático (vacío = solo HTTP en la red local)" ""
  ask TZ_VAL "Zona horaria" "America/Santiago"
  ask FIXED_KEY "¿Definir MASTER_KEY fija? (s/N; N = se genera en data/secret.key)" "N"
  MASTER_KEY=""
  if [[ "$FIXED_KEY" =~ ^[sSyY] ]]; then
    MASTER_KEY="$(openssl rand -hex 32)"
    c_warn "MASTER_KEY generada. Guárdala en un lugar seguro: $MASTER_KEY"
  fi
  if [[ -n "$DOMAIN" ]]; then SITE_ADDRESS="$DOMAIN"; else SITE_ADDRESS=":80"; fi
  MQTT_PASSWORD="$(openssl rand -hex 24)"
  sed \
    -e "s|^SITE_ADDRESS=.*|SITE_ADDRESS=${SITE_ADDRESS}|" \
    -e "s|^HTTP_PORT=.*|HTTP_PORT=${HTTP_PORT}|" \
    -e "s|^TZ=.*|TZ=${TZ_VAL}|" \
    -e "s|^MASTER_KEY=.*|MASTER_KEY=${MASTER_KEY}|" \
    -e "s|^MQTT_PASSWORD=.*|MQTT_PASSWORD=${MQTT_PASSWORD}|" \
    "$REPO_DIR/.env.example" >"$ENV_FILE"
  chmod 600 "$ENV_FILE"
  c_info "Escrito $ENV_FILE"
fi
# The deploy user (not root) runs update.sh / docker compose, so it must be able to read .env.
[[ -n "$TARGET_USER" ]] && chown "$TARGET_USER": "$ENV_FILE"

# ------------------------------------------------------------------ hardware acceleration
OVERRIDE="$DEPLOY_DIR/docker-compose.override.yml"
DEVICES=()
[[ -e /dev/dri/renderD128 ]] && DEVICES+=("/dev/dri/renderD128:/dev/dri/renderD128") && c_info "Detectada GPU (/dev/dri) → OpenVINO GPU / VAAPI disponibles"
[[ -e /dev/apex_0 ]] && DEVICES+=("/dev/apex_0:/dev/apex_0") && c_info "Detectado Coral PCIe"
USB_CORAL=0
if command -v lsusb >/dev/null 2>&1 && lsusb | grep -qiE '1a6e:089a|18d1:9302'; then
  USB_CORAL=1
  c_info "Detectado Coral USB"
fi
if [[ ${#DEVICES[@]} -gt 0 || $USB_CORAL -eq 1 ]]; then
  {
    echo "# Generado por install.sh — dispositivos de aceleración para Frigate"
    echo "services:"
    echo "  frigate:"
    echo "    devices:"
    for d in "${DEVICES[@]}"; do echo "      - $d"; done
    if [[ $USB_CORAL -eq 1 ]]; then echo "      - /dev/bus/usb:/dev/bus/usb"; fi
  } >"$OVERRIDE"
  c_info "Escrito $OVERRIDE (elige el detector en Sistema → Frigate)"
fi

# ------------------------------------------------------------------ disk (LVM)
# Ubuntu's installer leaves ~half of the disk unallocated in the LVM volume group (e.g. a 40 GB
# VM gets a ~19 GB root). Offer to grow the root LV (and its filesystem, -r) into that space.
extend_root_lv() {
  command -v lvs >/dev/null 2>&1 || return 0
  local src vg free_g size_g yn
  src="$(findmnt -no SOURCE / 2>/dev/null || true)"
  [[ -n "$src" ]] || return 0
  lvs "$src" >/dev/null 2>&1 || return 0 # root is not an LVM logical volume
  vg="$(lvs --noheadings -o vg_name "$src" | tr -d ' ')"
  free_g="$(vgs --noheadings --units g --nosuffix -o vg_free "$vg" | tr -d ' ')"
  size_g="$(lvs --noheadings --units g --nosuffix -o lv_size "$src" | tr -d ' ')"
  # ignore tiny leftovers (< 1 GB)
  awk -v f="${free_g:-0}" 'BEGIN { exit !(f >= 1) }' || return 0
  c_warn "El volumen raíz ($src, ${size_g%.*} GB) puede crecer ${free_g%.*} GB: el grupo LVM '$vg' tiene espacio sin asignar."
  ask yn "¿Extender ahora el volumen raíz para usar todo el espacio libre? (s/N)" "N"
  if [[ "$yn" =~ ^[sSyY] ]]; then
    c_info "lvextend -r -l +100%FREE $src"
    if lvextend -r -l +100%FREE "$src"; then
      c_info "Volumen extendido. Espacio en /: $(df -h / | awk 'NR==2 {print $2 " total, " $4 " libres"}')"
    else
      c_warn "No se pudo extender el volumen (detalle arriba). Reintenta con: sudo lvextend -r -l +100%FREE $src"
    fi
  else
    c_info "Sin cambios. Para hacerlo después: sudo lvextend -r -l +100%FREE $src"
  fi
}
extend_root_lv

# ------------------------------------------------------------------ start
mkdir -p "$DEPLOY_DIR"/{data,frigate/config,frigate/media,mosquitto/data,caddy/data,caddy/config}
cd "$DEPLOY_DIR"
c_info "Descargando imágenes (Frigate $(grep -E '^FRIGATE_IMAGE=' "$ENV_FILE" | cut -d= -f2))…"
docker compose pull caddy frigate mosquitto
c_info "Compilando core desde este repositorio…"
docker compose build core
docker compose up -d

IP="$(hostname -I | awk '{print $1}')"
PORT="$(grep -E '^HTTP_PORT=' "$ENV_FILE" | cut -d= -f2)"
SITE="$(grep -E '^SITE_ADDRESS=' "$ENV_FILE" | cut -d= -f2)"
echo
c_info "VigiCast está levantando."
if [[ "$SITE" == :* ]]; then
  URL="http://${IP}$([[ "$PORT" != "80" ]] && echo ":$PORT")"
else
  URL="https://${SITE}"
fi
echo "   Panel:   ${URL}/admin   (asistente de primer arranque)"
echo "   Player:  ${URL}/player  (ábrelo en cada TV)"
echo "   Logs:    cd $DEPLOY_DIR && docker compose logs -f core"
echo "   Update:  $DEPLOY_DIR/update.sh"
if [[ $GROUP_ADDED -eq 1 ]]; then
  echo
  c_warn "IMPORTANTE: $TARGET_USER fue agregado al grupo docker. Cierra la sesión SSH y vuelve a"
  c_warn "entrar para que surta efecto (hasta entonces 'docker' sin sudo dará 'permission denied')."
fi
