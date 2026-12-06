#!/bin/sh
# VigiCast — mosquitto entrypoint (mounted read-only at /vigicast/mosquitto-start.sh).
# Idempotent: safe on every start (docker restart, server reboot, power cut).
#
# The password file is rebuilt from MQTT_USER / MQTT_PASSWORD (deploy/.env) on EVERY start, so a
# credential change applies on restart. `mosquitto_passwd -c` refuses to overwrite an existing
# file ("Unable to open file ... for writing. File exists."), so it is generated in a fresh
# temporary path and atomically moved over the old one.
set -eu

DATA=/mosquitto/data
PASSWD="$DATA/passwd"

if [ -z "${MQTT_USER:-}" ] || [ -z "${MQTT_PASSWORD:-}" ]; then
  echo "vigicast: MQTT_USER / MQTT_PASSWORD missing (deploy/.env)" >&2
  exit 1
fi

mkdir -p "$DATA"
# leftovers of an interrupted start (power cut between create and move)
rm -f "$DATA"/passwd.tmp.*

umask 077
TMP="$DATA/passwd.tmp.$$"
mosquitto_passwd -b -c "$TMP" "$MQTT_USER" "$MQTT_PASSWORD"
# mosquitto 2.x warns (and future versions refuse) if the file is readable by others
chown mosquitto:mosquitto "$TMP"
chmod 0700 "$TMP"
mv -f "$TMP" "$PASSWD"

# the data dir must belong to the broker user (it drops root privileges)
chown mosquitto:mosquitto "$DATA"

exec mosquitto -c /mosquitto/config/mosquitto.conf
