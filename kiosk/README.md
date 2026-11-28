# Kiosk (pantallas)

El player es una página web (`/player/`). Cualquier equipo con un navegador moderno
(Chromium ≥ 90) sirve.

## Raspberry Pi (recomendado: Pi 4 / Pi 5, 2 GB+)

1. Instala **Raspberry Pi OS Bookworm (Desktop, 64-bit)** con Raspberry Pi Imager.
2. Copia `setup-pi.sh` a la Pi y ejecútalo como el usuario de escritorio:
   ```bash
   bash setup-pi.sh
   ```
   Pide la URL del servidor (ej. `http://192.168.1.20`), configura autologin, desactiva el
   blanqueo de pantalla y deja Chromium en modo kiosko con
   `--autoplay-policy=no-user-gesture-required` (labwc/Wayland).
3. Al reiniciar, la TV muestra un **código de 6 dígitos**. En el panel:
   **Pantallas → Agregar pantalla** → ingresa el código.

El token de la pantalla queda en `localStorage` del perfil de Chromium (y en una cookie de
respaldo). No uses `--incognito`: perdería el emparejamiento y el caché offline.

Se instala `cec-utils` para el futuro _player-agent_ (fase 2: encendido/apagado de la TV por
CEC según horario, temperatura y reinicio remoto).

## Alternativa: TV box Android + Fully Kiosk Browser

1. Instala **Fully Kiosk Browser** (Play Store).
2. _Start URL_: `http://IP-DEL-SERVIDOR/player/`
3. Ajustes recomendados:
   - Web Content Settings → **Autoplay Videos**: ON
   - Web Content Settings → **Enable JavaScript / Local Storage / Service Workers**: ON
   - Device Management → **Keep Screen On**: ON, **Launch on Boot**: ON
   - Kiosk Mode: ON (con PIN)
   - Advanced Web Settings → **Hardware acceleration**: ON
4. Empareja con el código como arriba.

## Depuración

Abre `/player/?debug=1` para ver estado del WebSocket, FPS, latencia, ítem actual y estado de
los streams de cámara.

> El Service Worker (caché offline de videos) requiere HTTPS o `localhost`. `setup-pi.sh` ya
> agrega `--unsafely-treat-insecure-origin-as-secure=<servidor>` cuando la URL es `http://`. En
> otros dispositivos con HTTP plano el player funciona igual pero sin caché offline; usa un
> dominio con HTTPS (Caddy) para habilitarlo.
