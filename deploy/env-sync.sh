#!/usr/bin/env bash
# Sourced by install.sh and update.sh.
# sync_env <env_file> <example_file>: appends every KEY=VALUE of the example that the env file
# does not define yet (neither active nor commented out), so new settings such as
# ANNOTATED_MAX_PER_CAMERA appear in existing installs and can be edited with sed.
# Existing values are never changed.
sync_env() {
  local env_file=$1 example=$2 line key added=0
  [[ -f "$env_file" && -f "$example" ]] || return 0
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^([A-Z_][A-Z0-9_]*)= ]] || continue
    key=${BASH_REMATCH[1]}
    if ! grep -qE "^[[:space:]]*#?[[:space:]]*${key}=" "$env_file"; then
      if [[ $added -eq 0 ]]; then
        printf '\n# --- Agregadas automáticamente desde .env.example (%s) ---\n' "$(date +%F)" >>"$env_file"
      fi
      printf '%s\n' "$line" >>"$env_file"
      printf '    + %s\n' "$line"
      added=$((added + 1))
    fi
  done <"$example"
  if [[ $added -gt 0 ]]; then
    printf '==> %d variable(s) nueva(s) agregada(s) a %s\n' "$added" "$env_file"
  fi
  return 0
}
