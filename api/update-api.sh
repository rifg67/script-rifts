#!/bin/bash
# Update API di VPS yang SUDAH terpasang (tanpa ganti AUTH_KEY)
RAW="${UPDATE_API_RAW:-https://raw.githubusercontent.com/rifg67/script-rifts/main/api}"
D="${UPDATE_API_DIR:-/usr/bin/api-xwan}"
API_PORT="${API_PORT:-5888}"

# API menjawab? (balasan HTTP apa pun, termasuk 401, berarti server hidup) lewat HTTPS atau HTTP polos
api_responds() {
  local i code
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if systemctl is-active --quiet apisellvpn.service; then
      code=$(curl -sk -m 3 -o /dev/null -w '%{http_code}' "https://127.0.0.1:$API_PORT/" 2>/dev/null)
      [ -n "$code" ] && [ "$code" != "000" ] && return 0
      code=$(curl -s -m 3 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$API_PORT/" 2>/dev/null)
      [ -n "$code" ] && [ "$code" != "000" ] && return 0
    fi
    sleep 1
  done
  return 1
}

# HTTPS dicek seperti yang dilakukan bot: nama domain + validasi sertifikat
api_report_tls() {
  local dom code
  dom=$(cat /etc/xray/domain 2>/dev/null)
  if [ -z "$dom" ]; then echo "ℹ️  domain tidak terbaca, cek sertifikat dilewati"; return; fi
  code=$(curl -s -m 5 --resolve "$dom:$API_PORT:127.0.0.1" -o /dev/null -w '%{http_code}' "https://$dom:$API_PORT/" 2>/dev/null)
  if [ -n "$code" ] && [ "$code" != "000" ]; then
    echo "🔒 HTTPS aktif dan sertifikat valid: https://$dom:$API_PORT"
  else
    echo "⚠️  HTTPS belum valid untuk $dom (sertifikat tidak terbaca, kedaluwarsa, atau beda nama)."
    echo "    API tetap bisa lewat HTTP polos sementara. Cek: ls -l /etc/xray/xray.crt /etc/xray/xray.key"
  fi
  if grep -q '^export API_PLAIN_HTTP="0"' /etc/profile 2>/dev/null; then
    echo "🔐 HTTP polos: MATI (hanya HTTPS)"
  else
    echo "ℹ️  HTTP polos masih aktif (masa transisi). Setelah bot memakai https://, matikan dengan:"
    echo "    sed -i '/^export API_PLAIN_HTTP=/d' /etc/profile; echo 'export API_PLAIN_HTTP=\"0\"' >> /etc/profile; systemctl restart apisellvpn"
  fi
}
[ -n "${UPDATE_API_LIB_ONLY:-}" ] && return 0 2>/dev/null   # hanya untuk pengujian

[ -d "$D" ] || { echo "api-xwan belum terpasang, jalankan api.sh dulu"; exit 1; }
cp "$D/api.js" "$D/api.js.bak" 2>/dev/null
cp "$D/api.js" "$D/api.js.prev" 2>/dev/null   # cadangan rollback (api.js.bak ikut ditimpa pasang-status.sh)
curl -fsSL "$RAW/api.js" -o "$D/api.new.js" && curl -fsSL "$RAW/delete_account.sh" -o "$D/delete_account.sh" || { echo "Gagal download"; exit 1; }
# Fix link Trojan: alamat server harus ${domain}, bukan placeholder bugkamu.com
for f in create_trojan.sh trial_trojan.sh; do
  if curl -fsSL "$RAW/$f" -o "$D/$f.new" && bash -n "$D/$f.new" 2>/dev/null; then
    mv "$D/$f.new" "$D/$f"; chmod +x "$D/$f"
  else
    rm -f "$D/$f.new"; echo "⚠️ Gagal update $f (file lama tetap dipakai)"
  fi
done
if node --check "$D/api.new.js" 2>/dev/null; then
  mv "$D/api.new.js" "$D/api.js"; chmod +x "$D"/delete_account.sh
  # api.js dari repo belum berisi /status, pasang lagi (aman diulang)
  curl -fsSL "$RAW/pasang-status.sh" | bash
  systemctl restart apisellvpn.service
  if api_responds; then
    echo "✅ API diperbarui"
    api_report_tls
  else
    echo "❌ API tidak menjawab setelah update. Mengembalikan versi lama..."
    cp "$D/api.js.prev" "$D/api.js" && systemctl restart apisellvpn.service
    if api_responds; then echo "↩️  API versi lama berjalan lagi"; else echo "⚠️  API masih tidak menjawab. Cek: journalctl -u apisellvpn -n 30"; fi
  fi
else
  rm -f "$D/api.new.js"; echo "❌ api.js baru error, batal (api.js lama tetap dipakai)"
fi
