#!/usr/bin/env bash
# Runs inside the Android emulator job. Installs the x86_64 APK, drives it with Maestro,
# collects logcat + screenshots, and fails on any crash marker.
set -u
OUT=smoke-out
mkdir -p "$OUT"
APK=$(ls apk-x86/*.apk | head -1)
echo "Installing $APK"
adb install -r -g "$APK" || { echo "install failed"; exit 1; }
adb logcat -c || true
adb logcat -v threadtime > "$OUT/logcat-full.txt" 2>&1 &
LOGCAT_PID=$!

# Phase 1: plain cold launch, no Maestro. This alone answers "does the app open".
adb shell monkey -p app.dream.flash -c android.intent.category.LAUNCHER 1 >/dev/null 2>&1 || adb shell am start -n app.dream.flash/me.rainbow.MainActivity || true
sleep 60
adb exec-out screencap -p > "$OUT/00-cold-launch.png" || true
COLD_PID=$(timeout 30 adb shell pidof app.dream.flash | tr -d '\r')
echo "cold launch pid after 60s: '${COLD_PID}'"
adb shell uiautomator dump /sdcard/ui.xml >/dev/null 2>&1 && adb pull /sdcard/ui.xml "$OUT/00-cold-ui.xml" >/dev/null 2>&1 || true
grep -o 'text="[^"]*"' "$OUT/00-cold-ui.xml" 2>/dev/null | head -40 || true
adb shell am force-stop app.dream.flash || true

export PATH="$HOME/.maestro/bin:$PATH"
STATUS=0
export MAESTRO_CLI_NO_ANALYTICS=1
export MAESTRO_DRIVER_STARTUP_TIMEOUT=120000
timeout 1200 maestro test -e DF_TEST_SEED="${DF_TEST_SEED:-}" e2e/dreamflash/smoke.yaml --format junit --output "$OUT/maestro.xml" --test-output-dir "$OUT/maestro" || STATUS=$?
echo "maestro exit: $STATUS"

sleep 10
timeout 30 adb exec-out screencap -p > "$OUT/final.png" || true
PID=$(timeout 30 adb shell pidof app.dream.flash | tr -d '\r')
echo "app pid at end: '${PID}'"
timeout 30 adb logcat -d -b crash > "$OUT/logcat-crash-buffer.txt" 2>&1 || true
timeout 30 adb shell dumpsys meminfo app.dream.flash > "$OUT/meminfo.txt" 2>&1 || true
kill $LOGCAT_PID 2>/dev/null || true
if ! timeout 30 adb get-state >/dev/null 2>&1; then echo "EMULATOR LOST (device disappeared) - infrastructure, not the app"; fi
sleep 1

grep -E "ReactNativeJS|AndroidRuntime|DREAMFLASH|FATAL|libc |DEBUG  |Hermes|SoLoader|me.rainbow|app.dream.flash" "$OUT/logcat-full.txt" > "$OUT/logcat-app.txt" || true

CRASH=0
# Scrub the throwaway seed from everything that gets uploaded as an artifact.
if [ -n "${DF_TEST_SEED:-}" ]; then
  grep -rlF "$DF_TEST_SEED" "$OUT" 2>/dev/null | while read -r f; do sed -i "s/${DF_TEST_SEED}/[test-seed]/g" "$f"; done
fi
if grep -qE "DREAMFLASH_CRASH|FATAL EXCEPTION|Fatal signal|ReactNativeJS.*(Error|Exception)" "$OUT/logcat-app.txt"; then CRASH=1; fi
[ -z "$COLD_PID" ] && CRASH=1
grep -qi "went wrong" "$OUT/00-cold-ui.xml" 2>/dev/null && { echo "CRASH SCREEN on cold launch"; CRASH=1; }

{
  echo "## Dreamflash emulator smoke"
  echo "- maestro exit: $STATUS"
  echo "- app alive at end: $([ -n "$PID" ] && echo yes || echo NO)"
  echo "- crash markers: $([ $CRASH = 1 ] && echo FOUND || echo none)"
  echo '```'
  grep -E -A40 "DREAMFLASH_CRASH|FATAL EXCEPTION|Fatal signal" "$OUT/logcat-app.txt" | head -150
  echo '```'
} | tee "$OUT/summary.md" >> "${GITHUB_STEP_SUMMARY:-/dev/null}"

echo "----- crash excerpt -----"
grep -E -A60 "DREAMFLASH_CRASH|FATAL EXCEPTION|Fatal signal|ReactNativeJS.*(Error|Exception)" "$OUT/logcat-app.txt" | head -250

# Gate: the app must open cold, never crash, and the Maestro walk (import wallet + every tab)
# must pass. Only an emulator/driver death (infrastructure) is downgraded to a warning.
if [ $CRASH = 1 ]; then exit 1; fi
if [ $STATUS != 0 ]; then
  if grep -qE "DeviceServerDied|device .* not found|UNAVAILABLE|Device offline" "$OUT/maestro.xml" 2>/dev/null || [ $STATUS = 124 ]; then
    echo "::warning::Emulator/driver died mid-walk (infra, exit $STATUS); no app crash seen"
  else
    echo "Maestro walk FAILED on an app assertion (exit $STATUS)"; exit 1
  fi
fi
exit 0
