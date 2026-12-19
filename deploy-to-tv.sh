#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
    echo "Usage: $0 <SAMSUNG_TV_IP> [TIZEN_CERT_PROFILE_NAME]"
    echo "Example: $0 192.168.1.120 MySamsungProfile"
    exit 1
fi

TV_IP="$1"
CERT_PROFILE="${2:-}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# Detect Tizen Studio CLI tools on PATH or standard install locations
for CANDIDATE in "$HOME/tizen-studio" "/opt/tizen-studio" "C:/tizen-studio"; do
    if [ -d "${CANDIDATE}/tools" ]; then
        export PATH="${CANDIDATE}/tools:${CANDIDATE}/tools/ide/bin:${PATH}"
    fi
done

if ! command -v sdb >/dev/null 2>&1 || ! command -v tizen >/dev/null 2>&1; then
    echo "Error: 'sdb' and 'tizen' CLI tools not found on PATH."
    echo "Tip: For 1-click installation WITHOUT Tizen Studio, open dist/VLC-Tizen-TV.wgt in Apps2Samsung."
    exit 1
fi

echo "[1/4] Connecting to Samsung TV at ${TV_IP}:26101..."
sdb connect "${TV_IP}:26101"
TARGET_NAME="$(sdb devices | awk 'NR>1 && $2=="device" {print $3; exit}')"

if [ -z "${TARGET_NAME}" ]; then
    echo "Error: Connected to ${TV_IP}, but no active target reported by 'sdb devices'."
    echo "Make sure Developer Mode is ON on the TV, Host PC IP is set to your computer IP, and TV was rebooted."
    exit 1
fi
echo "      Found TV Target: ${TARGET_NAME}"

echo "[2/4] Building & signing Tizen Web Widget..."
BUILD_TMP="$(mktemp -d)"
trap 'rm -rf "${BUILD_TMP}"' EXIT
cp -R "${SCRIPT_DIR}/config.xml" "${SCRIPT_DIR}/icon.png" "${SCRIPT_DIR}/index.html" \
      "${SCRIPT_DIR}/css" "${SCRIPT_DIR}/js" "${SCRIPT_DIR}/.project" "${SCRIPT_DIR}/.tproject" "${BUILD_TMP}/"

if [ -n "${CERT_PROFILE}" ]; then
    tizen package -t wgt -s "${CERT_PROFILE}" -- "${BUILD_TMP}"
else
    tizen package -t wgt -- "${BUILD_TMP}"
fi

SIGNED_WGT="$(find "${BUILD_TMP}" -maxdepth 1 -name "*.wgt" | head -n 1)"
mkdir -p "${SCRIPT_DIR}/dist"
cp "${SIGNED_WGT}" "${SCRIPT_DIR}/dist/VLC-Tizen-TV-signed.wgt"

echo "[3/4] Installing onto ${TARGET_NAME}..."
tizen install -n "$(basename "${SIGNED_WGT}")" -t "${TARGET_NAME}" -- "${BUILD_TMP}"

echo "[4/4] Launching VLC TV on ${TARGET_NAME}..."
tizen run -p VLCTizenTV.VLCMediaPlayer -t "${TARGET_NAME}" || true
echo "Done! VLC TV is now installed in your Samsung TV Apps row."
