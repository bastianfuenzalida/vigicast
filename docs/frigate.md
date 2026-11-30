# Frigate en VigiCast

VigiCast genera el `config.yml` de Frigate desde la base de datos (`core/src/frigate/generator.ts`)
y lo aplica con `POST /api/config/save?save_option=restart`. Frigate corre **solo en la red
interna de Docker**: su API (5000/8971), go2rtc (1984) y el restream RTSP (8554) no se publican.

## Versión fijada

- Imagen: `FRIGATE_IMAGE=ghcr.io/blakeblackshear/frigate:0.17.2` en `deploy/.env`. Nunca uses
  `:stable`: una actualización de Frigate puede cambiar el esquema del config y se hace a propósito.
- Esquema: `FRIGATE_CONFIG_VERSION` (por defecto `0.17-0`) se escribe como `version:` en el
  config. Si coincide con el esquema de la imagen, Frigate **no** migra (no reescribe) el archivo.

### Confirmar `FRIGATE_CONFIG_VERSION` en el servidor

El valor `0.17-0` se dedujo del patrón de versiones de Frigate (`0.14`, `0.15-1`, `0.16-0`…) y
**no se pudo verificar desde el PC de desarrollo**. Confírmalo una vez por cada versión de imagen:

```bash
cd ~/vigicast/deploy
IMG=$(grep -E '^FRIGATE_IMAGE=' .env | cut -d= -f2)
mkdir -p /tmp/frigate-probe && cat >/tmp/frigate-probe/config.yml <<'EOF'
mqtt:
  enabled: false
cameras:
  dummy:
    enabled: false
    ffmpeg:
      inputs:
        - path: rtsp://127.0.0.1:8554/dummy
          roles: [detect]
    detect:
      width: 640
      height: 360
EOF
# Config SIN "version:" → Frigate aplica todas sus migraciones y escribe la versión actual.
docker run --rm -d --name frigate-probe --shm-size=128mb -v /tmp/frigate-probe:/config "$IMG"
sleep 40; docker logs frigate-probe 2>&1 | grep -iE 'migrat|version' | tail -5
docker stop frigate-probe
grep -E '^version:' /tmp/frigate-probe/config.yml    # → p.ej. "version: 0.17-0"
```

Si el valor difiere, ajusta `FRIGATE_CONFIG_VERSION` en `deploy/.env`, corre `./deploy/update.sh`
y vuelve a **Sistema → Frigate → Aplicar cambios**. Luego borra `/tmp/frigate-probe` (`sudo rm -rf`,
Frigate escribe como root).

### Alerta «Frigate modificó el config»

Tras aplicar, core compara el SHA-256 del `config.yml` que escribió con el que queda en disco
cuando Frigate ya arrancó (y en cada consulta de **Sistema → Frigate**). Si difieren, Frigate
reescribió el archivo (normalmente una migración de esquema → `FRIGATE_CONFIG_VERSION` desfasado),
o alguien lo editó a mano. Corrige la versión como arriba y vuelve a aplicar: la alerta desaparece
cuando el archivo vuelve a coincidir.

> Si la alerta aparece siempre, incluso con la versión correcta, puede que `config/save`
> re-serialice el YAML en esta versión. Compara `deploy/frigate/config/config.yml` con la vista
> previa del panel (`diff`) para distinguir los casos.

## Resolución de detección obligatoria

Desde 0.17 VigiCast escribe siempre `detect.width/height`. Si una cámara habilitada no los tiene:

- el generador falla con `detect_size_missing` y nombra las cámaras;
- **Sistema → Frigate** muestra el error, deshabilita «Aplicar» y ofrece
  «Detectar resolución de las cámaras que faltan» (ffprobe del stream de detección);
- en **Cámaras → Vista previa → Probar stream**, probar el stream de detección guarda su ancho/alto.

Para el sub-stream típico de un XVR Dahua (704×480 o 640×360) la detección en CPU es liviana. No uses
el stream principal (1080p/4K) para detectar en una VM sin GPU.

## Claves a verificar contra la documentación de 0.17

La documentación pública ya corresponde a 0.18 y la página de referencia (`/configuration/reference`)
no estaba disponible al revisar. Confirmado: presets `preset-vaapi`, `preset-intel-qsv-h264`,
`preset-rpi-64-h264`; Edge TPU `type: edgetpu` + `device: usb|pci`; zonas con `coordinates`
relativas, `inertia`, `objects`.

**Pendiente de confirmar en el servidor** (si Frigate rechaza el config, el mensaje aparece en
Sistema → Frigate y se mantiene la configuración anterior):

| Clave generada                                                                                           | Qué revisar                                                                                                             |
| -------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `zones.<z>.filters.<label>.threshold`                                                                    | Que los filtros por zona sigan aceptando `threshold`.                                                                   |
| `detectors.cpu1.num_threads`                                                                             | Que siga siendo válido para `type: cpu`.                                                                                |
| `model:` OpenVINO (`ssdlite_mobilenet_v2.xml`, `input_tensor: nhwc`, `input_pixel_format: bgr`, 300×300) | Que el modelo siga incluido en `/openvino-model` de la imagen 0.17.2: `docker compose exec frigate ls /openvino-model`. |

Para validar un cambio sin tocar producción usa la misma técnica de arriba con el config generado
(Sistema → Frigate muestra la vista previa con credenciales ocultas).

## Credenciales

Las URLs RTSP (con usuario/clave del XVR) están **cifradas (AES-256-GCM) en la base de VigiCast**,
pero Frigate necesita leerlas en claro: quedan en `deploy/frigate/config/config.yml` (permisos 600,
volumen no expuesto por red, ignorado por git). Protege el acceso SSH/root al servidor y los respaldos
de ese directorio.

## Recursos (VM 2 vCPU / 4 GB)

Detector `cpu` (Sistema → Frigate → Detector) con 2 hilos, 5 fps de detección y sub-stream. OpenVINO
CPU también funciona en CPUs Intel con AVX2 y suele rendir mejor; prueba ambos y mira
«FPS cámara / detección» en Sistema → Estado. `FRIGATE_SHM_SIZE=256mb` alcanza para ~8 cámaras a
704×480.

## Probar el fallback de la vista con detección

**No detengas Frigate para esta prueba:** go2rtc vive dentro del contenedor de Frigate, así que al
pararlo también cae el video «En vivo» (MSE) y no hay a qué volver. En su lugar se desactiva solo el
proxy MJPEG de core con `ANNOTATED_MAX_PER_CAMERA=0`: toda petición a `/live-annotated/*` responde
`503 too_many_streams` sin llegar a Frigate, mientras `/live/*` sigue funcionando.

1. En el servidor, edita `deploy/.env`:
   ```bash
   cd ~/vigicast/deploy
   sed -i 's/^ANNOTATED_MAX_PER_CAMERA=.*/ANNOTATED_MAX_PER_CAMERA=0/' .env
   grep ANNOTATED .env          # → ANNOTATED_MAX_PER_CAMERA=0
   docker compose up -d core    # recrea core con la variable nueva (no hace falta rebuild)
   ```
2. Comprueba el rechazo desde el panel: **Cámaras → 👁 Vista previa → Con detección** queda en negro
   (en las herramientas del navegador, la petición `/live-annotated/<id>` responde `503`). La pestaña
   **En vivo** debe seguir funcionando.
3. En la TV abre `/player/?debug=1` (o recarga la pantalla con **Pantallas → Recargar**). Usa una
   regla con «Vista en la TV: Con detección» y dispárala con **▶ Probar** (o la prueba rápida de
   Inicio con duración ≥ 30 s).
4. Resultado esperado en la TV, en unos 3–5 s (3 intentos fallidos con 1 s entre cada uno):
   - la cámara aparece igual, pero con el video **En vivo** (sin recuadros), mismo layout y banner;
   - la línea `MJPEG:` del debug muestra `fallback→live: <id>`;
   - el siguiente heartbeat (≤ 15 s) trae `annotatedFallback: [{ id, at, reason: "HTTP 503" }]` y en
     **Pantallas** la tarjeta de esa pantalla muestra «Con detección → En vivo (fallback)».
5. Restaura el valor y recrea core:
   ```bash
   sed -i 's/^ANNOTATED_MAX_PER_CAMERA=.*/ANNOTATED_MAX_PER_CAMERA=4/' .env
   docker compose up -d core
   ```
   Las pantallas que cayeron a «En vivo» reintentan la vista con detección a los 10 minutos, o de
   inmediato si las recargas (**Pantallas → Recargar**).

El watchdog de «10 s sin cuadros» no se puede aislar en el servidor sin afectar también el vivo
(cualquier corte de Frigate corta go2rtc); queda cubierto por la lógica de reintentos del player, que
cuenta igual un cierre, un error HTTP o un stream sin cuadros.

### Memoria en el player

Con `?debug=1` la línea `MJPEG:` muestra por cámara `estado N f (M desc.) urls=K`: cuadros recibidos,
cuadros descartados porque el anterior seguía decodificándose y object URLs vivos. `urls` debe quedar
en 1–2 mientras se ve la cámara y en 0 tras ocultarla. La línea `Memoria JS:` usa
`performance.memory` (solo Chromium; en otros navegadores dice «n/d»): déjala unos minutos con la
cámara visible y comprueba que el valor no crece de forma sostenida.

## Video en vivo (MSE) y go2rtc

El vivo va player → core `/live/{id}` → go2rtc `/api/ws`. En el código de Frigate 0.17.2, nginx y la
API de Frigate hablan con go2rtc en `127.0.0.1:1984`, y el config de go2rtc que genera Frigate no
fija `api.listen`. Para no depender del valor por defecto, VigiCast escribe
`go2rtc.api.listen: ":1984"`: go2rtc escucha en todas las interfaces **del contenedor** (sigue sin
publicarse por Docker) y core lo alcanza en `frigate:1984`.

**Sistema → Estado → go2rtc** prueba ambos caminos:

| API directa | vía Frigate (5000) | Qué significa / qué hacer                                                                                                                                                                                                                                                                |
| ----------- | ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OK          | OK                 | Normal.                                                                                                                                                                                                                                                                                  |
| falla       | OK                 | go2rtc solo escucha en loopback: aplica los cambios a Frigate (escribe `listen: ":1984"`). Si sigue fallando, define `GO2RTC_WS_URL=ws://frigate:5000/live/mse/api/ws` en `deploy/.env` y `docker compose up -d core` (pasa por el nginx de Frigate; el snapshot seguirá usando ffmpeg). |
| falla       | falla              | Frigate no está levantado: `docker compose logs frigate`.                                                                                                                                                                                                                                |

En la TV, `?debug=1` muestra por stream `estado[fase] err="…" retries=N next=Ns`. Fases:
`mediasource` → `ws` (abriendo el WebSocket con core) → `mse` (esperando que go2rtc negocie el
códec) → `data` (esperando segmentos) → `playing`. Errores típicos:

- `ws_closed 1011 upstream_error ECONNREFUSED`: core no llega a go2rtc (ver tabla de arriba).
- `ws_closed 4401 unauthorized`: la pantalla no tiene esa cámara en sus reglas.
- `go2rtc: …codecs…` o `no_mse_reply_10s`: el códec de la cámara no lo soporta el navegador
  (H.265) → activa **Transcodificar a H.264** en la cámara.
- `no_data_10s (data)`: go2rtc negoció pero la cámara no entrega video (RTSP caído).

Los reintentos usan backoff exponencial con jitter (1, 2, 4, 8, 16, 30 s…). Un stream con
`(prewarm)` se mantiene conectado aunque no esté en pantalla (regla con «Precargar stream»).
Si la vista con detección falla 3 veces, el player **solo** cambia a «En vivo» cuando ese stream está
en `playing`; mientras tanto mantiene el último cuadro con recuadros y sigue reintentando
(`esperando vivo para fallback` en el debug, `annotatedFallbackPending` en el heartbeat).

## Confianza mínima por objeto

Cada objeto marcado en «Objetos a detectar y marcar» tiene su confianza mínima (por defecto persona
0,6, vehículos 0,7, animales 0,6). El generador escribe en `objects.filters.<label>`:

- `threshold` = ese valor, bajado al `minScore` de cualquier zona activa que vigile ese objeto (si
  no, la zona nunca podría disparar por debajo del umbral de la cámara);
- `min_score` = `min(threshold, 0.5)`: umbral por cuadro individual. Si fuera igual a `threshold`,
  un solo cuadro débil haría que Frigate pierda el seguimiento del objeto (Frigate usa por defecto
  0,5 / 0,7 con la misma lógica).

## Ocultar objetos detenidos en la vista con detección: no es posible

El endpoint MJPEG de Frigate 0.17.2 (`GET /api/{cámara}`, `MediaMjpegFeedQueryParams`) solo acepta
`fps`, `height`, `bbox`, `timestamp`, `zones`, `mask`, `motion` y `regions`. No hay parámetro para
excluir objetos estacionarios: con `bbox=1` Frigate dibuja todos los objetos seguidos. Filtrarlos en
el player exigiría redibujar los recuadros desde los eventos MQTT/API (otro trabajo). Por eso no se
implementó. Para reducir recuadros de objetos fijos (autos estacionados) desmarca ese objeto en la
cámara o súbele la confianza mínima.
