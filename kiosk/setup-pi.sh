#!/usr/bin/env bash
# VigiCast kiosk for Raspberry Pi OS Bookworm (Desktop, Wayland/labwc).
# Usage:  curl/scp this file to the Pi, then:  bash setup-pi.sh
# Opens Chromium in kiosk mode on the VigiCast player at boot.
set -euo pipefail

if [[ $EUID -eq 0 ]]; then
  echo "Ejecuta como el usuario de escritorio (no root); se usará sudo cuando haga falta." >&2
  exit 1
fi

read -r -p "URL del servidor VigiCast (ej. http://192.168.1.20): " SERVER
SERVER="${SERVER%/}"
if [[ ! "$SERVER" =~ ^https?:// ]]; then
  echo "La URL debe empezar con http:// o https://" >&2
  exit 1
fi
PLAYER_URL="$SERVER/player/"
read -r -p "¿Rotar pantalla? (0/90/180/270) [0]: " ROTATE
ROTATE="${ROTATE:-0}"

echo "==> Instalando paquetes"
sudo apt-get update -y
sudo apt-get install -y --no-install-recommends chromium-browser cec-utils curl || sudo apt-get install -y chromium cec-utils curl
CHROMIUM="$(command -v chromium-browser || command -v chromium)"

echo "==> Arranque en escritorio con autologin y sin blanqueo de pantalla"
sudo raspi-config nonint do_boot_behaviour B4 || true
sudo raspi-config nonint do_blanking 1 || true
# Ensure the labwc (Wayland) compositor is used (default on Bookworm since 2024)
sudo raspi-config nonint do_wayland W3 2>/dev/null || true

mkdir -p "$HOME/.config/labwc" "$HOME/.local/bin"

# Service Workers (offline video cache) need a secure origin; on plain-HTTP LANs, whitelist the server.
EXTRA_FLAGS="--user-data-dir=$HOME/.config/vigicast-chromium"
if [[ "$SERVER" =~ ^http:// ]]; then
  EXTRA_FLAGS="$EXTRA_FLAGS --unsafely-treat-insecure-origin-as-secure=$SERVER"
fi

cat >"$HOME/.local/bin/vigicast-kiosk" <<EOF
#!/usr/bin/env bash
# Waits for the server, then (re)launches Chromium in kiosk mode forever.
URL="$PLAYER_URL"
until curl -fsS -o /dev/null --max-time 5 "${SERVER}/healthz"; do sleep 5; done
while true; do
  "$CHROMIUM" \\
    --kiosk "\$URL" \\
    --noerrdialogs --disable-infobars --no-first-run \\
    --autoplay-policy=no-user-gesture-required \\
    --disable-session-crashed-bubble --disable-features=Translate,TranslateUI \\
    --check-for-update-interval=31536000 \\
    --overscroll-history-navigation=0 --disable-pinch \\
    --enable-features=OverlayScrollbar \\
    --ozone-platform=wayland \\
    --password-store=basic \\
    $EXTRA_FLAGS
  sleep 3
done
EOF
chmod +x "$HOME/.local/bin/vigicast-kiosk"

AUTOSTART="$HOME/.config/labwc/autostart"
touch "$AUTOSTART"
sed -i '/vigicast-kiosk/d' "$AUTOSTART"
echo "$HOME/.local/bin/vigicast-kiosk &" >>"$AUTOSTART"

if [[ "$ROTATE" != "0" ]]; then
  OUT="$(wlr-randr 2>/dev/null | awk 'NR==1{print $1}')"
  if [[ -n "$OUT" ]]; then
    sed -i '/wlr-randr/d' "$AUTOSTART"
    sed -i "1i wlr-randr --output $OUT --transform $ROTATE" "$AUTOSTART"
  fi
fi

# Hide the mouse pointer (the player also hides it with CSS)
if ! grep -q 'cursor' "$HOME/.config/labwc/environment" 2>/dev/null; then
  echo "XCURSOR_SIZE=1" >>"$HOME/.config/labwc/environment"
fi

echo "==> Listo. Al reiniciar, la TV mostrará $PLAYER_URL"
echo "    En el panel: Pantallas → Agregar pantalla, e ingresa el código que aparece."
read -r -p "¿Reiniciar ahora? (s/N): " R
[[ "$R" =~ ^[sSyY] ]] && sudo reboot || true
