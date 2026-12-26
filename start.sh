#!/bin/sh
# FILE: start.sh
# PATH: start.sh  (প্রজেক্টের রুটে)
#
# OTC ওয়ার্কার ব্যাকগ্রাউন্ডে (ক্র্যাশ করলে নিজে আবার চালু), তারপর Node সার্ভার।
# ওয়ার্কার বন্ধ/ভুল হলেও Node সার্ভার ও রিয়েল মার্কেট চলতে থাকে।

if [ -n "$WORKER_SECRET" ] && [ -n "$QUOTEX_EMAIL" ]; then
  export OTC_WORKER_URL="http://127.0.0.1:${WORKER_PORT:-8001}"
  (
    cd /data || exit 0
    while true; do
      /opt/venv/bin/python /app/worker/main.py
      echo "[start.sh] OTC worker exited — restarting in 15s"
      sleep 15
    done
  ) &
else
  echo "[start.sh] OTC worker off (WORKER_SECRET / QUOTEX_EMAIL not set)"
fi

exec node server.js
