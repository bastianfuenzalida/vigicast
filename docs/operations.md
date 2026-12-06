# Operación: reinicios y cortes de luz

VigiCast debe volver a operar solo tras `sudo reboot` o un corte de luz, sin que nadie entre al
servidor. Esta página explica qué lo garantiza y cómo probarlo.

## Qué hace cada servicio al arrancar

| Servicio    | Al arrancar                                                                                                | Tolerancia a archivos existentes / corte de luz                                                                                                                                                                                             |
| ----------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mosquitto` | `deploy/mosquitto-start.sh` regenera `data/passwd` desde `MQTT_USER`/`MQTT_PASSWORD` del `.env`            | Genera en un temporal nuevo y lo mueve encima (`mosquitto_passwd -c` no sobrescribe). Borra temporales de un arranque interrumpido. Sin persistencia (`persistence false`): no hay `mosquitto.db` que se pueda corromper.                   |
| `core`      | Lee o crea `data/secret.key`, aplica migraciones, escribe el `config.yml` inicial de Frigate solo si falta | Migraciones idempotentes; SQLite en WAL. `secret.key` y `config.yml` se escriben de forma **atómica** (temporal + fsync + rename): tras un corte quedan con el contenido anterior o el nuevo, nunca truncados. Limpia temporales huérfanos. |
| `frigate`   | Lee `/config/config.yml`                                                                                   | Reintenta MQTT; si no conecta, el contenedor se reinicia (`restart: unless-stopped`) hasta que el broker responda.                                                                                                                          |
| `caddy`     | Lee el `Caddyfile` y sus certificados en `caddy/data`                                                      | Sin archivos generados al arrancar.                                                                                                                                                                                                         |

Cambiar la clave MQTT: edita `MQTT_PASSWORD` en `deploy/.env` y `docker compose up -d` (mosquitto,
core y Frigate toman la nueva al recrearse).

## Healthchecks y orden de arranque

`docker compose ps` muestra `(healthy)` para los cuatro servicios:

| Servicio    | Healthcheck                                                                              |
| ----------- | ---------------------------------------------------------------------------------------- |
| `mosquitto` | `mosquitto_sub` con las credenciales del `.env` a `$SYS/broker/uptime` (`-W 3`)          |
| `core`      | `GET /healthz` (definido en el `Dockerfile`)                                             |
| `frigate`   | `GET http://127.0.0.1:5000/api/version` (`start_period` 180 s: el primer arranque tarda) |
| `caddy`     | API de administración local `http://127.0.0.1:2019/config/`                              |

`core` espera a `mosquitto` healthy, y `frigate` espera a `core` y `mosquitto` healthy.
**Ojo:** esto solo ordena `docker compose up`. Tras un reboot, Docker reinicia los contenedores por
su política de reinicio, sin esperar dependencias. Por eso todos se recuperan solos: core
reintenta MQTT cada 3 s y Frigate se reinicia hasta que el broker responde.

## Alerta «Detección inactiva»

Si core lleva **más de 60 s** sin conexión a MQTT (desde que arrancó o desde que se cortó), Inicio y
Sistema → Estado muestran en rojo «Detección inactiva: el bus MQTT no responde». La caída y la
recuperación quedan en **Sistema → Auditoría** (`mqtt_down` / `mqtt_restored`, con la duración). Un
corte breve (< 60 s) no alerta.

## Prueba de reinicio (hacer tras cada cambio de despliegue importante)

1. Con todo funcionando, anota la hora y reinicia:
   ```bash
   sudo reboot
   ```
2. Vuelve a entrar por SSH (1–2 min) y espera a que todo quede sano:
   ```bash
   cd ~/vigicast/deploy
   watch -n 5 docker compose ps        # Ctrl+C cuando los 4 digan (healthy)
   ```
   Esperado, en ≤ 3–4 min: `caddy`, `core`, `frigate`, `mosquitto` en `Up … (healthy)`. Ninguno en
   `Restarting`.
3. Revisa que mosquitto no tenga el error del bug original:
   ```bash
   docker compose logs mosquitto | grep -iE 'error|warning' || echo "sin errores"
   ```
   No debe aparecer `Unable to open file /mosquitto/data/passwd for writing` ni warnings de
   permisos del `passwd`.
4. En el panel: **Inicio** sin alerta roja; **Sistema → Estado** con MQTT conectado y Frigate operativo.
   Si viste la alerta durante el arranque, en **Sistema → Auditoría** debe haber un `mqtt_restored`
   posterior.
5. **Detección real sin intervención:** que una persona entre a la zona de una cámara con regla
   activa. La TV debe mostrar la cámara y ocultarla tras la permanencia; en **Inicio → Detecciones
   recientes** aparece el evento con fuente `frigate` (no `manual`).
6. Si algo falla, recoge esto antes de tocar nada:
   ```bash
   docker compose ps
   docker compose logs --tail=100 mosquitto core frigate
   ```

### Variante: corte de luz

Igual que arriba pero cortando la energía de la VM (en Proxmox: **Stop**, no Shutdown) y volviendo a
encenderla. Comprueba además que `deploy/frigate/config/config.yml` no quedó vacío:

```bash
wc -c deploy/frigate/config/config.yml   # > 0
ls -a deploy/frigate/config/ | grep '\.tmp-' || echo "sin temporales"
```
