#!/usr/bin/env bash
# Updates a VigiCast server from git. Run ON THE SERVER, from anywhere:
#   ~/vigicast/deploy/update.sh
# Steps: check free disk → refuse if there are local changes → git pull → build core → up -d →
# prune orphaned images / old build cache → status + logs.
set -euo pipefail

DEPLOY_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_DIR="$(cd "$DEPLOY_DIR/.." && pwd)"
# shellcheck source=env-sync.sh
. "$DEPLOY_DIR/env-sync.sh"

info() { printf '\033[1;36m==>\033[0m %s\n' "$*"; }
fail() { printf '\033[1;31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }

command -v docker >/dev/null || fail "Docker no está instalado. Ejecuta primero: sudo ./deploy/install.sh"
docker info >/dev/null 2>&1 || fail "Sin acceso a Docker. ¿Tu usuario está en el grupo 'docker'? (cierra la sesión SSH y vuelve a entrar tras install.sh)"
[[ -f "$DEPLOY_DIR/.env" ]] || fail "Falta $DEPLOY_DIR/.env. Ejecuta primero: sudo ./deploy/install.sh"

# ------------------------------------------------------------------ free disk
# A build needs room for a new image layer + build cache; running out mid-build leaves Docker in a
# bad state. Check both the repo filesystem and Docker's data dir (they may differ).
MIN_FREE_GB="${MIN_FREE_GB:-2}"
free_gb() { df -Pk "$1" 2>/dev/null | awk 'NR==2 {printf "%.1f", $4/1024/1024}'; }
DOCKER_ROOT="$(docker info -f '{{.DockerRootDir}}' 2>/dev/null || echo /var/lib/docker)"
for dir in "$REPO_DIR" "$DOCKER_ROOT"; do
  [[ -e "$dir" ]] || continue
  FREE="$(free_gb "$dir")"
  [[ -n "$FREE" ]] || continue
  if awk -v f="$FREE" -v m="$MIN_FREE_GB" 'BEGIN { exit !(f < m) }'; then
    fail "Disco casi lleno: ${FREE} GB libres en $dir (mínimo ${MIN_FREE_GB} GB para actualizar).
       Ejecuta:  docker image prune -f && docker builder prune -f
       y revisa: docker system df ; sudo du -xh --max-depth=1 / | sort -h | tail
       Guía completa: docs/operations.md → «Disco lleno»."
  fi
done
info "Espacio libre OK ($(free_gb "$REPO_DIR") GB)"

cd "$REPO_DIR"
# Tracked files only: .env, data/ and generated configs are git-ignored and never block the update.
if ! git diff --quiet || ! git diff --cached --quiet; then
  git status --short
  fail "Hay cambios locales sin commitear en el servidor (arriba). El servidor solo debe recibir cambios por git: descártalos (git checkout -- <archivo>) o súbelos desde tu PC."
fi

BEFORE="$(git rev-parse --short HEAD)"
info "git pull (actual: $BEFORE)"
# Show git's real error; only suggest "divergent history" when that is actually the cause.
if ! PULL_OUT="$(git pull --ff-only 2>&1)"; then
  printf '%s\n' "$PULL_OUT" >&2
  if grep -qiE 'diverg|not possible to fast-forward|non-fast-forward' <<<"$PULL_OUT"; then
    fail "git pull falló: el historial del servidor divergió de GitHub. Revisa con: git status && git log --oneline -5"
  elif grep -qiE 'no space left|disk quota' <<<"$PULL_OUT"; then
    fail "git pull falló: sin espacio en disco. Ver docs/operations.md → «Disco lleno»."
  elif grep -qiE 'could not resolve host|unable to access|connection|timed out|authentication|permission denied' <<<"$PULL_OUT"; then
    fail "git pull falló: no se pudo conectar o autenticar con GitHub (detalle arriba)."
  else
    fail "git pull falló (detalle arriba)."
  fi
fi
printf '%s\n' "$PULL_OUT"
AFTER="$(git rev-parse --short HEAD)"
if [[ "$BEFORE" == "$AFTER" ]]; then info "Sin commits nuevos ($AFTER)"; else info "Actualizado $BEFORE → $AFTER"; git log --oneline "$BEFORE..$AFTER"; fi

info "Variables nuevas de .env.example"
sync_env "$DEPLOY_DIR/.env" "$REPO_DIR/.env.example"

cd "$DEPLOY_DIR"
info "docker compose build core"
docker compose build core
info "docker compose up -d"
docker compose up -d --remove-orphans

# Only dangling images (previous core builds, now untagged) and build cache older than 3 days:
# never touches images in use or tagged ones such as Frigate.
info "Limpieza de imágenes huérfanas y caché de build (> 72 h)"
docker image prune -f || true
docker builder prune -f --filter until=72h || true

info "Estado de los servicios"
docker compose ps
echo
info "Últimas 50 líneas de core"
docker compose logs --no-color --tail=50 core || true
echo
info "Últimas 50 líneas de frigate"
docker compose logs --no-color --tail=50 frigate || true
