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

## Disco lleno

### Qué protege el disco automáticamente

| Qué                            | Límite / retención                                                                                                                                 | Dónde se configura                                  |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| Logs de los contenedores       | 3 × 10 MB por servicio (`logging` en el compose)                                                                                                   | `deploy/docker-compose.yml`                         |
| Snapshots de Frigate           | Solo cámaras con reglas habilitadas, solo al entrar a las zonas de esas reglas (`required_zones`) y solo de objetos que disparan; retención 3 días | Sistema → Ajustes → «Retención de snapshots»        |
| Log de detecciones de VigiCast | 7 días (limpieza cada hora)                                                                                                                        | Sistema → Ajustes → «Retención de detecciones»      |
| Contenido subido               | 20 GB en total; además se rechaza toda subida si quedan < 1 GB libres                                                                              | Sistema → Ajustes → «Límite total de contenido»     |
| Imágenes Docker                | `update.sh` borra imágenes huérfanas y caché de build de más de 72 h                                                                               | —                                                   |
| Actualización                  | `update.sh` aborta si hay < 2 GB libres                                                                                                            | `MIN_FREE_GB=3 ./deploy/update.sh` para otro mínimo |

Frigate 0.17.2 no permite limitar snapshots por tipo de objeto: los objetos que no disparan reglas se
guardan con retención 0 y su limpieza interna (cada 5 min) los borra en la siguiente pasada.

**Sistema → Estado → Almacenamiento** muestra el uso del disco (amarillo < 20 % libre, rojo < 10 %), el
contenido, los snapshots (con el más antiguo, para verificar que la retención se aplica) y el log de
detecciones. Los cambios de nivel quedan en **Sistema → Auditoría** (`disk_warning`, `disk_critical`,
`disk_ok`). El valor se mide cada 5 minutos.

### Diagnóstico

```bash
df -h /                                        # espacio total / libre
docker system df                               # imágenes, contenedores, volúmenes y caché de build
sudo du -xh --max-depth=1 / 2>/dev/null | sort -h | tail -15
cd ~/vigicast/deploy
sudo du -sh data/media frigate/media/clips frigate/media/* data/vigicast.db* 2>/dev/null
sudo du -sh /var/lib/docker/containers/*/*-json.log 2>/dev/null | sort -h | tail -5   # logs
```

### Limpieza (de menos a más agresiva)

1. **Snapshots:** Sistema → Estado → «Limpiar snapshots antiguos» (o baja la retención en Ajustes y
   pulsa el botón: borra a través de Frigate, sin dejar registros rotos).
2. **Docker:** `docker image prune -f && docker builder prune -f`. Si sigue lleno:
   `docker image prune -a -f` (borra **todas** las imágenes sin contenedor; el próximo `update.sh`
   las vuelve a descargar o construir).
3. **Contenido:** Contenido → borra videos que no estén en ninguna playlist («En N playlists»).
4. **Logs del sistema:** `sudo journalctl --vacuum-size=200M`.
5. **Ampliar el disco:** si la VM usa LVM con espacio sin asignar (instalación por defecto de Ubuntu):
   ```bash
   sudo vgs                                     # columna VFree
   sudo lvextend -r -l +100%FREE "$(findmnt -no SOURCE /)"
   ```
   Si el grupo no tiene espacio libre, primero amplía el disco en Proxmox (Hardware → Disk Action →
   Resize), luego `sudo growpart /dev/sda 3 && sudo pvresize /dev/sda3` y el `lvextend` de arriba
   (ajusta disco y partición a lo que muestre `lsblk`).

No borres a mano archivos dentro de `deploy/frigate/media/clips`: Frigate los sigue referenciando en su
base de datos. Usa el botón o baja la retención.
