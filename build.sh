#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DIST_DIR="${SCRIPT_DIR}/dist"
WGT_OUT="${DIST_DIR}/VLC-Tizen-TV.wgt"

mkdir -p "${DIST_DIR}"
rm -f "${WGT_OUT}"

# W3C / Samsung Tizen Widget (.wgt) spec requires config.xml at archive root
(
    cd "${SCRIPT_DIR}"
    zip -9 -r "${WGT_OUT}" \
        config.xml \
        icon.png \
        index.html \
        css/ \
        js/ \
        -x "*.DS_Store" "*__MACOSX*"
)

echo "Built unsigned Tizen TV package: ${WGT_OUT} ($(wc -c < "${WGT_OUT}") bytes)"
