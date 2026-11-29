#!/bin/bash
# insshws.sh - pasang proxy WebSocket SSH/OpenVPN (ws.py).
# Tanpa binary pihak ketiga, tanpa cek lisensi, hanya mengunduh dari repo sendiri.
set -e
REPO="https://raw.githubusercontent.com/rifg67/script-rifts/main/"
WS_SHA256=""   # opsional: isi hasil `sha256sum ws.py` agar unduhan diverifikasi

# teks status 101: baris 1 = teks, baris 2 = warna
file_path="/etc/handeling"
if [ ! -s "$file_path" ]; then
    printf 'rifganss Server Connected\nBLUE\n' > "$file_path"
fi

apt-get install -y python3 >/dev/null 2>&1 || true

# 1) UNDUH & PERIKSA DULU (ws lama belum disentuh, jadi kalau gagal VPS tetap jalan)
TMP="$(mktemp /tmp/ws.py.XXXXXX)"
trap 'rm -f "$TMP"' EXIT
wget -q -O "$TMP" "${REPO}sshws/ws.py"
[ -s "$TMP" ] || { echo "[ERROR] ws.py kosong / gagal diunduh, dibatalkan" >&2; exit 1; }
if [ -n "$WS_SHA256" ] && ! echo "$WS_SHA256  $TMP" | sha256sum -c - >/dev/null 2>&1; then
    echo "[ERROR] hash ws.py tidak cocok, dibatalkan" >&2
    exit 1
fi
python3 -c 'import ast,sys; ast.parse(open(sys.argv[1]).read())' "$TMP"   # cek sintaks tanpa menulis file lain

# 2) CARI PORT DROPBEAR YANG BENAR-BENAR LISTEN (default 109)
DB_PORT="$(ss -tlnp 2>/dev/null | awk '/dropbear/ {n=split($4,a,":"); print a[n]}' | grep -x '109' | head -1 || true)"
[ -z "$DB_PORT" ] && DB_PORT="$(ss -tlnp 2>/dev/null | awk '/dropbear/ {n=split($4,a,":"); print a[n]}' | head -1 || true)"
[ -z "$DB_PORT" ] && DB_PORT=109
echo "[INFO] ws SSH akan diarahkan ke dropbear port $DB_PORT"

# 3) BARU BERSIHKAN ws LAMA & PASANG YANG BARU
for s in ws ws-ovpn; do
    systemctl disable --now "$s" >/dev/null 2>&1 || true
    rm -f "/etc/systemd/system/$s.service"
done
rm -f /usr/local/bin/ws /usr/local/bin/ws-ovpn

install -m 755 "$TMP" /usr/local/bin/ws.py

cat > /etc/systemd/system/ws.service << END
[Unit]
Description=WebSocket SSH/OpenVPN proxy (ws.py)
After=network.target nss-lookup.target

[Service]
Type=simple
User=nobody
Group=nogroup
ExecStart=/usr/bin/python3 /usr/local/bin/ws.py 10015:127.0.0.1:${DB_PORT} 10012:127.0.0.1:1194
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
sleep 1
systemctl is-active --quiet ws.service && echo "[OK] ws aktif (10015 -> ${DB_PORT}, 10012 -> 1194)" || echo "[GAGAL] ws tidak aktif: cek journalctl -u ws -n 20"
