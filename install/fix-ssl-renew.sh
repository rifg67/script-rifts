#!/bin/bash
# fix-ssl-renew.sh -- pasang ssl_renew.sh versi baru (kompatibel haproxy) dan pastikan cron-nya ada.
# Pemakaian:  bash fix-ssl-renew.sh          (pasang saja)
#             bash fix-ssl-renew.sh --now    (pasang, lalu langsung perpanjang bila sisa umur < 30 hari)
[ "$(id -u)" = 0 ] || { echo "Jalankan sebagai root." >&2; exit 1; }

cat > /usr/local/bin/ssl_renew.sh <<'RIFTS_SSL_EOF'
#!/bin/bash
# ssl_renew.sh -- perpanjang sertifikat domain VPS (acme.sh, mode standalone).
# Port 80 dipegang haproxy, jadi haproxy dan nginx dihentikan SEMENTARA, hanya bila sisa umur
# sertifikat < 30 hari. Setelah terbit, hap.pem dibangun ulang dan service dinyalakan lagi.
# Kalau gagal, sertifikat lama dikembalikan dan service tetap dinyalakan.
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
ACME_HOME="${ACME_HOME:-/root/.acme.sh}"
ACME="$ACME_HOME/acme.sh"
XRAY_DIR="${XRAY_DIR:-/etc/xray}"
HAP="${HAP:-/etc/haproxy/hap.pem}"
LOG="${SSL_LOG:-/root/renew_ssl.log}"
DAYS="${RENEW_BEFORE_DAYS:-30}"
CRT="$XRAY_DIR/xray.crt"; KEY="$XRAY_DIR/xray.key"

domain=$(cat "$XRAY_DIR/domain" 2>/dev/null)
[ -n "$domain" ] || { echo "$(date '+%F %T') domain kosong" >> "$LOG"; exit 1; }

# masih lama -> tidak ngapa-ngapain (tanpa downtime)
if openssl x509 -in "$CRT" -noout -checkend $((DAYS*86400)) >/dev/null 2>&1; then
    exit 0
fi

exec >> "$LOG" 2>&1
echo "=== $(date '+%F %T') perpanjang sertifikat $domain ==="
BK=$(mktemp -d /root/ssl-backup-XXXXXX)
cp -a "$CRT" "$KEY" "$HAP" "$BK"/ 2>/dev/null

start_all() { systemctl start nginx; systemctl restart xray; systemctl start haproxy; }
restore_old() {
    cp -a "$BK"/xray.crt "$BK"/xray.key "$XRAY_DIR"/ 2>/dev/null
    cp -a "$BK"/hap.pem "$HAP" 2>/dev/null
}

if [ ! -x "$ACME" ]; then
    echo "GAGAL: $ACME tidak ada. Jalankan menu fixcert."
    exit 1
fi

final=1
systemctl stop haproxy nginx
sleep 1
if command -v ss >/dev/null 2>&1 && ss -ltn '( sport = :80 )' 2>/dev/null | grep -q LISTEN; then
    echo "GAGAL: port 80 masih dipakai proses lain, perpanjangan dibatalkan."
    start_all
    exit 1
fi

"$ACME" --set-default-ca --server letsencrypt
"$ACME" --renew -d "$domain" --ecc --force
rc=$?

# ambil langsung dari folder acme (tidak mengubah lokasi --installcert yang tersimpan)
SRC="$ACME_HOME/${domain}_ecc"; [ -d "$SRC" ] || SRC="$ACME_HOME/$domain"
if { [ $rc -eq 0 ] || [ $rc -eq 2 ]; } \
   && cp "$SRC/fullchain.cer" "$CRT.new" && cp "$SRC/$domain.key" "$KEY.new" \
   && [ -s "$CRT.new" ] && [ -s "$KEY.new" ] \
   && openssl x509 -in "$CRT.new" -noout -checkend $((7*86400)); then
    mv -f "$CRT.new" "$CRT"; mv -f "$KEY.new" "$KEY"
    chmod 644 "$KEY"
    cat "$KEY" "$CRT" > "$HAP"
    echo "OK: sertifikat baru terpasang ($(openssl x509 -in "$CRT" -noout -enddate))"
    final=0
else
    rm -f "$CRT.new" "$KEY.new"
    restore_old
    echo "GAGAL menerbitkan sertifikat (kode $rc). Sertifikat lama dikembalikan dari $BK"
fi
start_all
exit $final
RIFTS_SSL_EOF
chmod +x /usr/local/bin/ssl_renew.sh

# cron: pastikan tepat satu baris, baris cron lain tidak diubah
( crontab -l 2>/dev/null | grep -v 'ssl_renew.sh'; echo "15 03 */3 * * /usr/local/bin/ssl_renew.sh" ) | crontab -

echo "ssl_renew.sh terpasang."
echo "Cron   : $(crontab -l | grep ssl_renew.sh)"
echo "Domain : $(cat /etc/xray/domain 2>/dev/null)"
echo "Sertifikat sekarang: $(openssl x509 -in /etc/xray/xray.crt -noout -enddate 2>/dev/null)"
if [ "${1:-}" = "--now" ]; then
    echo "Menjalankan perpanjangan..."
    /usr/local/bin/ssl_renew.sh; echo "kode keluar: $?"
    tail -5 /root/renew_ssl.log 2>/dev/null
    echo "Sertifikat sesudah: $(openssl x509 -in /etc/xray/xray.crt -noout -enddate 2>/dev/null)"
fi
