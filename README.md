# VigiCast

Señalética digital + CCTV reactivo. Convierte cualquier TV en una pantalla de publicidad que,
cuando detecta personas en zonas definidas de las cámaras de seguridad, muestra el video en vivo
de esa cámara sobre la publicidad y luego vuelve a la publicidad.

Appliance autoinstalable (`docker compose`), **sin configuración hardcodeada**: grabadores,
canales, zonas, pantallas, reglas, contenido y marca se configuran desde el panel web.

```
 Cámaras/XVR ──RTSP──► Frigate (+go2rtc) ──MQTT──► core ──WS──► players (TVs)
                             ▲    │                 │  ▲
                 config.yml ─┘    └─ MSE/WS ── /live proxy ┘
                      (generado por core)        Caddy :80/:443 → core
```

| Carpeta   | Contenido                                                         |
| --------- | ----------------------------------------------------------------- |
| `core/`   | Node 22 + TypeScript + Fastify, SQLite (Drizzle), MQTT, WebSocket |
| `admin/`  | Panel React + Vite + Tailwind (es/en), servido en `/admin`        |
| `player/` | Player JS vanilla (Raspberry Pi / TV box), servido en `/player`   |
| `deploy/` | `docker-compose.yml`, `Caddyfile`, `mosquitto.conf`, `install.sh` |
| `kiosk/`  | `setup-pi.sh` (Chromium kiosko) y guía para Fully Kiosk           |
| `docs/`   | Arquitectura, protocolo del player, roadmap                       |

## Instalación (Ubuntu 24.04)

Requisitos: CPU x86-64 (Intel con iGPU recomendado para OpenVINO), 4 GB RAM, 20 GB disco,
en la misma red que el grabador.

```bash
git clone git@github.com:<org>/vigicast.git ~/vigicast && cd ~/vigicast
sudo ./deploy/install.sh
# si te agregó al grupo docker: cierra la sesión SSH y vuelve a entrar
```

El script instala Docker, pregunta puerto / dominio (HTTPS automático con Caddy) / zona horaria
/ MASTER_KEY opcional, genera `deploy/.env` (con contraseña MQTT aleatoria), detecta GPU Intel y
Google Coral para Frigate y levanta el stack. Solo Caddy expone puertos; Frigate, go2rtc y
Mosquitto quedan en la red interna de Docker. También agrega tu usuario al grupo `docker` para
usar `docker compose` y `update.sh` sin `sudo`. Frigate va fijado a una versión exacta
(`FRIGATE_IMAGE`, ver [docs/frigate.md](docs/frigate.md)).

**Actualizar:** `./deploy/update.sh` (ver «Flujo de desarrollo»).

Las migraciones de base de datos se aplican automáticamente al arrancar.

**Respaldo:** `deploy/data/` (base de datos, contenido, `secret.key`) y `deploy/.env`.
Sin la `MASTER_KEY` (o `data/secret.key`) no se pueden descifrar las credenciales guardadas.

## Primer arranque

Abre `http://IP-DEL-SERVIDOR/admin`. El asistente pide:

1. Usuario administrador y contraseña.
2. Nombre del local, zona horaria (por defecto `America/Santiago`) e idioma.
3. Marca white-label: nombre del producto y colores (el logo se sube luego en **Sistema → Ajustes**).

## Guía rápida (ej. XVR Dahua)

1. **Grabadores → Agregar grabador**: marca _Dahua_, IP, puertos (RTSP 554 / HTTP 80), usuario y
   clave → **Probar** (muestra el modelo). Al guardar se abre **Descubrir canales**: marca los
   canales a importar (los nombres vienen del XVR vía `ChannelTitle`) y elige stream _sub_ para
   detección.
2. **Cámaras → 👁 Vista previa** para confirmar imagen. Usa **Probar stream** sobre el stream de
   detección: guarda su ancho/alto (obligatorio en Frigate 0.17; también hay un botón para todas
   las cámaras en **Sistema → Frigate**). Si el codec es H.265, activa _Transcodificar a H.264_
   en la cámara (los navegadores no reproducen H.265).
3. **Cámaras → Zonas**: **Nueva zona**, haz clic sobre la imagen para dibujar el polígono
   (arrastra para mover puntos, clic derecho para borrar, manijas intermedias para insertar),
   **Terminar** y **Guardar**. Opcional: máscaras de movimiento.
4. **Sistema → Frigate → Aplicar cambios a Frigate**. Frigate se reinicia; si no responde en 60 s
   se restaura la configuración anterior.
5. **Pantallas**: en la TV abre `http://IP-DEL-SERVIDOR/player/` (ver `kiosk/`). Aparece un código
   de 6 dígitos → **Agregar pantalla** → ingresa el código, nombre y playlist.
6. **Contenido**: sube videos/imágenes (se transcodifican a H.264/AAC 1080p). **Playlists**: crea
   una, agrega elementos y ordénalos arrastrando. Asígnala a la pantalla.
7. **Reglas → Nueva regla**: cámara/zona → pantallas, modo _PiP_ o _pantalla completa_,
   permanencia (8 s por defecto), enfriamiento, prioridad, horario y banner
   (`📹 Zona videovigilada – {camera}`).
8. **Probar**: botón **▶ Probar** en la regla, **Mostrar en pantallas** en la vista previa de la
   cámara, o _Prueba rápida_ en Inicio. Pasa por el motor de reglas igual que una detección real.

## Flujo de desarrollo

El servidor **solo** recibe cambios por git; nunca se edita código en él.

```text
PC (Windows)                         GitHub (privado)            Servidor vigicast (192.168.50.153)
editar → npm test / lint / build  →  git push            →       cd ~/vigicast && ./deploy/update.sh
```

`deploy/update.sh` (en el servidor, como `bastian`, sin sudo):

1. Aborta con un mensaje claro si hay cambios locales sin commitear en archivos versionados
   (`deploy/.env`, `deploy/data` y la config generada de Frigate están en `.gitignore` y no cuentan).
2. `git pull --ff-only`, `docker compose build core`, `docker compose up -d`.
3. Aplica el compose completo a los 4 servicios (`docker compose up -d --remove-orphans`, que solo
   recrea los contenedores cuya configuración o imagen cambió) e indica cuáles se recrearon.
4. Borra imágenes huérfanas y caché de build de más de 72 h.
5. Espera hasta 90 s a que los 4 servicios estén `healthy` (`HEALTH_WAIT_S` para otro plazo). Si alguno
   no lo está, muestra su estado y sus últimas 20 líneas de log y termina con error. Frigate en
   `starting` (primer arranque, hasta 3 min) solo avisa.

Las migraciones de la base de datos corren solas al arrancar core.

## Reinicios y cortes de luz

Todo vuelve solo tras un reboot o corte de luz (arranques idempotentes, escrituras atómicas,
healthchecks en los 4 servicios). Prueba y detalles: [docs/operations.md](docs/operations.md).

## Depurar en el servidor

```bash
cd ~/vigicast/deploy
docker compose ps                                  # estado y healthcheck de cada servicio
docker compose logs -f --tail=100 core             # API, reglas, MQTT, players (JSON pino)
docker compose logs -f --tail=100 frigate          # cámaras, detector, errores de config
docker compose logs --tail=100 mosquitto caddy
docker compose logs core | grep -E '"level":(40|50)'   # solo warnings/errores de core
docker compose exec core node -e "fetch('http://frigate:5000/api/version').then(r=>r.text()).then(console.log)"
docker compose exec frigate cat /config/config.yml | head -50   # config vigente (contiene credenciales)
docker compose restart core                        # reiniciar un servicio
docker stats --no-stream                           # CPU / RAM por contenedor
```

Desde el navegador: **Sistema → Estado** (Frigate, MQTT, FPS por cámara), **Sistema → Frigate**
(errores bloqueantes, alerta de config modificado, vista previa del config) y `/player/?debug=1`
en una pantalla.

## Desarrollo

```bash
npm install
npm test                      # tests del motor de reglas, generador Frigate (snapshots), etc.
npm run lint && npm run format:check

# core (http://localhost:3000) sin Frigate: arranca igual, MQTT reintenta en segundo plano
cd core && cp ../.env.example .env   # ajusta las variables "Development only"
NODE_ENV=development DATA_DIR=./data FRIGATE_CONFIG_DIR=./data/frigate-config npm run dev

# admin con recarga en caliente (proxy a core): http://localhost:5173/admin/
npm run dev -w admin
```

- Nueva migración: edita `core/src/db/schema.ts` y ejecuta `npm run db:generate -w core`.
- `ffmpeg`/`ffprobe` deben estar en el PATH para subir contenido y tomar snapshots fuera de Docker.

## Seguridad

- Credenciales de grabadores y URLs RTSP cifradas con AES-256-GCM (MASTER_KEY) en la base de
  VigiCast; la API solo las devuelve enmascaradas. **Frigate necesita las URLs RTSP en claro**:
  quedan dentro de `deploy/frigate/config/config.yml` (permisos 600, volumen no expuesto por red,
  ignorado por git). Protege el acceso al servidor y a sus respaldos.
- Frigate (5000/8971), go2rtc (1984) y el restream RTSP (8554) nunca se publican en el compose.
- Contraseñas con bcrypt; sesiones en cookie `httpOnly` + `SameSite=Strict` (+ `Secure` en HTTPS);
  rate limiting en el login; verificación de `Origin` en peticiones que modifican datos.
- Roles: **administrador** (todo) y **operador** (contenido, playlists y asignación de playlist).
- Log de auditoría de cambios en **Sistema → Auditoría**.
- El player nunca habla con go2rtc: core hace de proxy autenticado en `/live/{id}` y cada
  pantalla solo puede abrir las cámaras de sus reglas.

Ver [docs/architecture.md](docs/architecture.md), [docs/frigate.md](docs/frigate.md) y
[docs/roadmap.md](docs/roadmap.md).
