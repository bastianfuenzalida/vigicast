# Arquitectura

## Servicios (docker compose)

| Servicio    | Rol                                                  | Expuesto |
| ----------- | ---------------------------------------------------- | -------- |
| `caddy`     | Reverse proxy, HTTPS automático                      | 80/443   |
| `core`      | API, panel, player, motor de reglas, proxy de video  | no       |
| `frigate`   | Detección de objetos (+ go2rtc para restream y MSE)  | no       |
| `mosquitto` | Bus MQTT Frigate → core (usuario/clave desde `.env`) | no       |

Volúmenes: `deploy/data` (SQLite, contenido, logo, `secret.key`), `deploy/frigate/config`
(compartido core ↔ Frigate: core escribe `config.yml`), `deploy/frigate/media` (snapshots).

## Core (`core/src`)

```
index.ts            arranque y cableado de servicios
app.ts              Fastify: plugins, hooks (sesión, Origin), estáticos, rutas
db/                 schema Drizzle + migraciones (core/drizzle)
settings/           ajustes tipados (zod) guardados en la tabla settings
auth/               bcrypt, sesiones, guards por rol, auditoría
recorders/          drivers RecorderDriver: dahua (digest + ChannelTitle), hikvision (ISAPI), generic
cameras/            resolución de URLs RTSP (plantillas por marca), snapshot, ffprobe
frigate/generator   BD → config.yml determinista (snapshot-tested)
frigate/manager     aplicar: POST /api/config/save?save_option=restart, espera 60 s, rollback
triggers/           TriggerSource (adapter): frigate-mqtt, manual  [fase 2: dahua_native, hikvision_isapi, webhook]
rules/engine        motor puro con reloj inyectado (permanencia, cooldown, prioridad, horario, split)
rules/runtime       triggers → engine → cambios de pantalla (tick 250 ms)
players/hub         WS de players: emparejamiento, config, comandos, heartbeat
live/proxy          WS /live/:id ↔ go2rtc /api/ws (autenticado)
media/service       subida → cola ffmpeg (H.264/AAC 1080p faststart) + miniatura
system/license      stub de licencias Ed25519 offline (no bloquea nada)
```

### Nombres en Frigate

| VigiCast         | Frigate / go2rtc                                                  |
| ---------------- | ----------------------------------------------------------------- |
| cámara `id=3`    | cámara `cam3`                                                     |
| zona `id=12`     | zona `zone12`                                                     |
| stream detección | `cam3_det` (go2rtc)                                               |
| stream vista     | `cam3_view` (+ `ffmpeg:cam3_view#video=h264` si se transcodifica) |

MQTT: `frigate/zone12/person = N` → evento `{cameraId: 3, zoneId: 12, active: N>0}`;
`frigate/cam3/person` → evento de cámara completa (`zoneId: null`). Si Frigate publica
`frigate/available = offline` o se cae MQTT, todas las zonas pasan a inactivas.

### Motor de reglas

- Una **activación** existe por (regla, cámara). Se crea con un evento activo que coincide con
  alguna fuente de la regla (zona exacta, o `zoneId = null` = cualquier detección), si la regla
  está habilitada, en horario y fuera de cooldown.
- Cuando todas las zonas de la activación quedan inactivas se programa su fin a
  `ahora + permanencia`; una nueva detección lo cancela.
- Al terminar comienza el **cooldown** de esa (regla, cámara).
- Un evento de salida (`active=false`) se descuenta de **todas** las activaciones de la cámara,
  aunque la regla se haya editado; al editar una regla se podan las zonas que ya no vigila.
- **Tiempo máximo** (`max_show_seconds`, 300 s por defecto, 0 = sin límite): si se pierde el
  mensaje "0" de MQTT la activación se corta igual y aplica cooldown.
- `anyZone` solo lo emite el disparo manual. El evento de cámara completa de Frigate
  (`frigate/camN/person`) llega con `zoneId=null, anyZone=false` y no dispara reglas de zona.
- Por pantalla gana la activación de **mayor prioridad**; con empate se queda la que ya estaba
  (sin parpadeo). En modo `split` se muestran todas las cámaras activas (máx. 4).
- core es la fuente de verdad: el player solo ejecuta `show_camera` / `hide_camera`.

## Protocolo del player (`/ws/player`)

Player → core

| type        | campos                                                                               |
| ----------- | ------------------------------------------------------------------------------------ |
| `hello`     | `token?`, `version`, `info{userAgent,width,height}` (primer mensaje, ≤10 s)          |
| `heartbeat` | cada 15 s: `currentMedia`, `state`, `showingCameras`, `streams`, `fps`, `latencyMs`… |
| `ping`      | → `pong`                                                                             |

core → player

| type          | campos                                                                                                          |
| ------------- | --------------------------------------------------------------------------------------------------------------- |
| `pairing`     | `code` (6 dígitos), `branding`                                                                                  |
| `paired`      | `token`, `screenId` (el player lo guarda en localStorage + cookie)                                              |
| `unpaired`    | el player borra su token y vuelve a emparejar                                                                   |
| `config`      | `screen`, `branding`, `playlist{items[]}`, `cameras[{id,name,prewarm,liveUrl}]`                                 |
| `show_camera` | `mode`, `pip{position,size}`, `cameras[{id,name,viewMode,liveUrl,annotatedUrl}]`, `banner`, `sound`, `pauseAds` |
| `hide_camera` |                                                                                                                 |
| `reload`      |                                                                                                                 |
| `identify`    | `name`, `durationMs`                                                                                            |

Video en vivo: `ws(s)://host/live/{cameraId}?token=…` (o cookie `vc_player`) — protocolo MSE de
go2rtc (`{"type":"mse","value":"<codecs>"}` → `{"type":"mse","value":"<mime>"}` + segmentos fMP4).

### Robustez del player

- Dos slots alternados con crossfade (sin pantallazo negro).
- Service Worker: shell offline + caché de videos con soporte de `Range`; la última config se
  guarda en localStorage para arrancar sin red.
- Watchdogs: recarga si el video no avanza en 20 s; reconexión WS con backoff exponencial y
  jitter; reconexión de streams sin datos por 10 s; si se pierde el WS mostrando cámara, se oculta
  a los 15 s.

## Vista con detección (recuadros)

Regla con `viewMode = "annotated"` → el player muestra la vista de depuración MJPEG de Frigate
(recuadros con etiqueta y confianza) en lugar del video MSE, con el mismo layout, banner y fades.

```
player ──fetch──► core GET /live-annotated/{id} ──► frigate:5000/api/cam{id}?fps=&height=&bbox=1
                  (token del player o sesión,        &timestamp=0&zones=0&mask=0&motion=0&regions=0
                   cámaras de sus reglas; máx.
                   ANNOTATED_MAX_PER_CAMERA por cámara)
```

- Parámetros verificados en el código de Frigate v0.17.2 (`MediaMjpegFeedQueryParams`): la altura
  es `height` (no `h`). Frigate no acota `fps`/`height` (fps=0 divide por cero): core los limita
  a 1–10 fps y 120–1080 px. El MJPEG sale de los cuadros de detección, así que la resolución real es
  la de detección.
- El upstream se aborta cuando el cliente se desconecta (`close` del ServerResponse).
- En el player, cada cuadro es un object URL: como máximo hay dos vivos (el mostrado y el que se
  decodifica; si llega otro mientras tanto se descarta). Se revocan al cambiar de cuadro y al
  ocultar, y el reader del `fetch` se cancela al ocultar (con `AbortController`).
- Prueba del fallback: ver [frigate.md](frigate.md#probar-el-fallback-de-la-vista-con-detección).
- El player lee el stream con `fetch()` y separa los JPEG (FFD8…FFD9) para vigilar cada cuadro: sin
  cuadros en 10 s reabre; tras 3 fallos seguidos cae a la vista MSE para esa cámara (10 min) y lo
  informa en el heartbeat (`annotatedFallback`). No se pre-calienta: se abre al mostrar y se cierra
  al ocultar.
- `cameras.track_objects` define qué detecta y dibuja Frigate (`objects.track` = track_objects ∪
  objetos de las zonas); los objetos de cada zona siguen definiendo qué dispara. Si
  `annotated_fps` > `detect_fps` **y al menos una regla habilitada usa `viewMode = "annotated"`
  con esa cámara**, el generador sube `detect.fps` (máx. 10) y Sistema → Frigate lo avisa como
  ajuste automático (más CPU). Sin esa regla, `detect.fps` no se toca.

## Ajuste de imagen de cámara (`rules.fit_mode`)

`cover` (default: llena el marco recortando bordes) · `contain` (imagen completa con barras) ·
`fill` (estira) · `adapt` (solo PiP: el marco toma la proporción real de la cámara; el tamaño
configurado se aplica al lado mayor y se mantiene la esquina; fuera de PiP se muestra como
`contain`).

Toda la geometría vive en **`player/layout.js`**, que comparten el player, la vista previa del panel
(`admin/src/layout.ts`) y los tests de core (`core/test/layout.test.ts`):

- `objectFit(fit, isPip)`: valor CSS `object-fit` para `<video>` (En vivo) y `<canvas>` (Con detección).
- `contentRect(fit, frameW, frameH, srcW, srcH, isPip)`: dónde queda la imagen dentro del marco
  (en `cover`, `x`/`y` negativos = parte recortada) y la escala `sx`/`sy`.
- `mapBox(box, rect, frameW, frameH)`: lleva una caja en píxeles de la fuente a coordenadas del marco
  con **la misma** escala y offset, recortada al marco. El futuro overlay `live_ai` debe dibujar sus
  cajas con esto para que no se desfasen en `cover`/`fill`.
- `pipFrame(pos, size%, screenW, screenH, fit, srcW, srcH)`: posición y tamaño del PiP.

Para `adapt`, el player usa primero la resolución real (`video.videoWidth/videoHeight` en vivo, tamaño
del cuadro decodificado en «Con detección») y, antes del primer cuadro, la guardada en la cámara
(`show_camera.cameras[].viewSize` / `detectSize`; «Probar stream» guarda la del stream de vista y la del
de detección). Se recalcula en `loadedmetadata`/`resize` del video, al cambiar el tamaño del cuadro y
al redimensionar la ventana.
