#!/usr/bin/env bash
# Updates a VigiCast server from git. Run ON THE SERVER, from anywhere:
#   ~/vigicast/deploy/update.sh
# Steps: refuse if there are local changes → git pull → build core → up -d → status + logs.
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

cd "$REPO_DIR"
# Tracked files only: .env, data/ and generated configs are git-ignored and never block the update.
if ! git diff --quiet || ! git diff --cached --quiet; then
  git status --short
  fail "Hay cambios locales sin commitear en el servidor (arriba). El servidor solo debe recibir cambios por git: descártalos (git checkout -- <archivo>) o súbelos desde tu PC."
fi

BEFORE="$(git rev-parse --short HEAD)"
info "git pull (actual: $BEFORE)"
git pull --ff-only || fail "git pull falló (¿historial divergente?). Revisa con: git status && git log --oneline -5"
AFTER="$(git rev-parse --short HEAD)"
if [[ "$BEFORE" == "$AFTER" ]]; then info "Sin commits nuevos ($AFTER)"; else info "Actualizado $BEFORE → $AFTER"; git log --oneline "$BEFORE..$AFTER"; fi

info "Variables nuevas de .env.example"
sync_env "$DEPLOY_DIR/.env" "$REPO_DIR/.env.example"

cd "$DEPLOY_DIR"
info "docker compose build core"
docker compose build core
info "docker compose up -d"
docker compose up -d --remove-orphans

info "Estado de los servicios"
docker compose ps
echo
info "Últimas 50 líneas de core"
docker compose logs --no-color --tail=50 core || true
echo
info "Últimas 50 líneas de frigate"
docker compose logs --no-color --tail=50 frigate || true
