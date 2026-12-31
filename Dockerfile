# FILE: Dockerfile
# PATH: Dockerfile  (প্রজেক্টের রুটে — server.js যেখানে সেখানেই)
#
# এক কন্টেইনারে দুটি জিনিস: (১) Node ব্যাকএন্ড (server.js) (২) Python OTC ওয়ার্কার।
# Render-এ একটিই ফ্রি Web Service লাগে → ফ্রি ৭৫০ ঘণ্টার মধ্যে থাকে।
FROM node:20-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-pip python3-venv git ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Node নির্ভরতা (শুধু ব্যাকএন্ডের — ফ্রন্টএন্ড আলাদা Static Site)
COPY package.json ./
RUN npm install --omit=dev

# Python ওয়ার্কার + pyquotex ফর্ক (নির্দিষ্ট কমিট, যাতে হঠাৎ বদলে না যায়)
COPY worker/requirements.txt worker/requirements.txt
RUN python3 -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r worker/requirements.txt
RUN git clone https://github.com/usmanch96/quotex-historical-data.git /opt/pq \
 && cd /opt/pq && git checkout 18f415d2af0165a2530b5f668dcc4f9637f58d06 && rm -rf .git

COPY server.js ./
# অটো-ট্রেড অটোপাইলট সার্ভারে সিগনাল ইঞ্জিন চালায় (ফ্রন্টএন্ডের একই ফাইল)
COPY src/signalEngine.js src/volumeProfile.js src/footprint.js src/autoBrain.js src/geminiBrain.js ./src/
COPY worker ./worker
COPY start.sh ./
RUN chmod +x start.sh && mkdir -p /data

ENV NODE_ENV=production \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/opt/pq

CMD ["./start.sh"]
