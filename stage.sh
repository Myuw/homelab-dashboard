#!/bin/sh
set -eu
config=${1:?Supply a mounted HA config directory}
test -f "$config/configuration.yaml" || { echo "Missing configuration.yaml" >&2; exit 1; }
dest="$(cd "$config" && pwd)/www/homelab"
mkdir -p "$config/www"
mkdir "$dest"
cd "$(dirname "$0")"
mkdir "$dest/css" "$dest/js"
cp index.html "$dest/"
cp css/panel.css "$dest/css/"
settings=js/config.js
if [ -f private/config.js ]; then settings=private/config.js; fi
cp "$settings" "$dest/js/config.js"
cp js/ha.js js/icons.js js/i18n.js js/mock.js js/sensors.js js/panel.js "$dest/js/"
