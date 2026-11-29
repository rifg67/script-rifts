#!/bin/bash
# insshws.sh - pasang proxy WebSocket SSH/OpenVPN (ws.py).
# Tanpa binary pihak ketiga, tanpa cek lisensi, hanya mengunduh dari repo sendiri.
set -e
REPO="https://raw.githubusercontent.com/rifg67/script-rifts/main/"
WS_SHA256=""   # isi dengan hasil `sha256sum ws.py` agar unduhan diverifikasi (opsional)

# teks status 101: baris 1 = teks, baris 2 = warna
file_path="/etc/handeling"
if [ ! -s "$file_path" ]; then
    printf 'rifganss Server Connected\nBLUE\n' > "$file_path"
fi

apt-get install -y python3 >/dev/null 2>&1 || true

# bersihkan ws lama (binary & service)
for s in ws ws-ovpn; do
    systemctl disable --now "$s" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$s.service"
done
rm -f /usr/local/bin/ws /usr/local/bin/ws-ovpn

wget -q -O /usr/local/bin/ws.py "${REPO}sshws/ws.py"
if [ -n "$WS_SHA256" ] && ! echo "$WS_SHA256  /usr/local/bin/ws.py" | sha256sum -c - >/dev/null 2>&1; then
    echo "[ERROR] hash ws.py tidak cocok, dibatalkan" >&2
    rm -f /usr/local/bin/ws.py
    exit 1
fi
python3 -m py_compile /usr/local/bin/ws.py
chmod 755 /usr/local/bin/ws.py

cat > /etc/systemd/system/ws.service << 'END'
[Unit]
Description=WebSocket SSH/OpenVPN proxy (ws.py)
After=network.target nss-lookup.target

[Service]
Type=simple
User=nobody
Group=nogroup
ExecStart=/usr/bin/python3 /usr/local/bin/ws.py 10015:127.0.0.1:109 10012:127.0.0.1:1194
Restart=always
RestartSec=2
LimitNOFILE=65535
NoNewPrivileges=true
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
PrivateDevices=true
ProtectKernelTunables=true

[Install]
WantedBy=multi-user.target
END

systemctl daemon-reload
systemctl enable --now ws.service
