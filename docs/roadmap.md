# Roadmap y puntos de extensión

## Fase 1 (implementada)

Core, panel y player; grabadores Dahua y genérico (Hikvision incluido vía ISAPI, sin probar en
terreno); cámaras; editor de zonas y máscaras; generación y aplicación de config de Frigate con
rollback; triggers Frigate (MQTT) y manual; emparejamiento de pantallas; playlists; reglas
full/pip (split ya funciona como beta); usuarios admin/operador; asistente; `install.sh`;
`setup-pi.sh`; log de detecciones (sin snapshot) con retención.

## Fase 2 — dónde se enchufa cada cosa

| Funcionalidad        | Punto de extensión ya existente                                                                                                                                                                                     |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dahua_native`       | `TriggerSource` + fila en `trigger_sources` (config JSON por canal). Long-poll `eventManager.cgi?action=attach&codes=[SmartMotionHuman,CrossRegionDetection,VideoMotion]` con `authFetch` (digest ya implementado). |
| `hikvision_isapi`    | `TriggerSource`; `/ISAPI/Event/notification/alertStream`.                                                                                                                                                           |
| `webhook`            | `trigger_sources.token_hash`; ruta `POST /api/triggers/:id?token=`.                                                                                                                                                 |
| Split                | `rules.mode = 'split'` ya soportado por motor y player; falta pulir UI.                                                                                                                                             |
| Vigencia / franjas   | `playlist_items.valid_from/valid_to/time_windows` ya en BD, API y payload del player.                                                                                                                               |
| player-agent (CEC)   | `screens.power_schedule` ya en BD/API; nuevo canal WS para el agente.                                                                                                                                               |
| Snapshots en eventos | `detection_events.snapshot_file` + Frigate snapshots habilitados.                                                                                                                                                   |
| Export / import      | Settings + tablas serializables; cifrar con passphrase (AES-GCM, `SecretBox`).                                                                                                                                      |
| 2FA TOTP             | `users.totp_secret_enc`, `users.totp_enabled`; gancho en `/api/auth/login`.                                                                                                                                         |

## Fase 3

- **Licencias**: `system/license.ts` valida tokens Ed25519 offline (`LICENSE_PUBLIC_KEY`) contra
  `settings.installationId`. Hoy solo informa (`enforced: false`).
- **Multi-sitio**: cada appliance tiene `installationId`. Un servidor central consumirá la API
  existente (o un canal saliente core → central) sin cambiar el modelo local.
