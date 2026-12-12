#!/bin/bash
REPO="https://raw.githubusercontent.com/rifg67/script-rifts/main/"
apt install rclone
printf "q\n" | rclone config
# rclone.conf TIDAK lagi diunduh dari repo (isinya token Google Drive = rahasia).
# Buat remote Google Drive milik sendiri bernama "dr":  rclone config
if ! grep -q '^\[dr\]' /root/.config/rclone/rclone.conf 2>/dev/null; then
    echo "[!] Remote rclone 'dr' belum ada. Jalankan: rclone config (buat remote bernama dr)"
fi
git clone  https://github.com/casper9/wondershaper.git
cd wondershaper
make install
cd
rm -rf wondershaper
wget -q ${REPO}install/limit.sh && chmod +x limit.sh && ./limit.sh
    
rm -f /root/set-br.sh
rm -f /root/limit.sh
