#!/bin/bash
# autocpu - cek izin IP (daftar: repo rifg67/script-rifts/ipx) + watchdog service.
#
# Prinsip:
#  1. GitHub/jaringan bermasalah atau isi daftar tidak valid => lisensi DILEWATI,
#     bukan dianggap banned.
#  2. IP dicocokkan persis (bukan potongan teks).
#  3. Tidak mengunduh lalu menjalankan kode dari repo secara otomatis.
#     Kalau ada versi baru, cukup diberitahukan (update lewat menu Update).

PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin

# Kontak yang tampil di banner "banned". Isi dengan kontakmu sendiri.
ADMIN_WA=""     # contoh: 62812xxxxxxxx
ADMIN_TG=""     # contoh: username_telegram_kamu

REPO="https://raw.githubusercontent.com/rifg67/script-rifts/main/"
IPX_URL="${AUTOCPU_IPX_URL:-${REPO}ipx}"
MASAAKTIF_FILE="${AUTOCPU_MASAAKTIF:-/etc/masaaktif}"
CRON_FILE="${AUTOCPU_CRON:-/etc/cron.d/cpu_otm}"
DETEK_BIN="${AUTOCPU_DETEK:-/usr/bin/detek}"
VER_FILE="${AUTOCPU_VER:-/opt/.ver}"

LICENSE_STATE="unknown"   # ok | banned | unknown

fetch_ipx() {
    local body
    body=$(curl -fsS --max-time 15 "$IPX_URL" 2>/dev/null | tr -d '\r') || return 1
    printf '%s\n' "$body" | grep -qE '^### [^ ]+ [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]+(\.[0-9]+){3}[[:space:]]*$' || return 1
    printf '%s\n' "$body"
}

show_banned() {
    echo -e "\033[1;93m────────────────────────────────────────────\033[0m"
    echo -e "\033[42m          404 NOT FOUND AUTOSCRIPT          \033[0m"
    echo -e "\033[1;93m────────────────────────────────────────────\033[0m"
    echo -e ""
    echo -e "            \033[91;1mPERMISSION DENIED !\033[0m"
    echo -e "   \033[0;33mYour VPS\033[0m $ipsaya \033[0;33mHas been Banned\033[0m"
    if [[ -n "$ADMIN_WA" || -n "$ADMIN_TG" ]]; then
        echo -e "     \033[0;33mBuy access permissions for scripts\033[0m"
        echo -e "             \033[0;33mContact Admin :\033[0m"
        [[ -n "$ADMIN_WA" ]] && echo -e "      \033[2;32mWhatsApp\033[0m wa.me/${ADMIN_WA}"
        [[ -n "$ADMIN_TG" ]] && echo -e "      \033[2;32mTelegram\033[0m t.me/${ADMIN_TG}"
    fi
    echo -e "\033[1;93m────────────────────────────────────────────\033[0m"
}

install_detek() {
    {
        local tmp
        tmp=$(mktemp)
        if wget -q -O "$tmp" "${REPO}install/detek" && [[ -s "$tmp" ]]; then
            install -m 755 "$tmp" "$DETEK_BIN"
        fi
        rm -f "$tmp"
        if [[ -x "$DETEK_BIN" ]]; then
            cat > "$CRON_FILE" << END
SHELL=/bin/sh
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
*/5 * * * * root $DETEK_BIN
END
            "$DETEK_BIN"
        fi
    } &> /dev/null &
}

checking_sc() {
    local list useexp today serverV localV
    ipsaya=$(curl -4 -fsS --max-time 8 ipv4.icanhazip.com 2>/dev/null | tr -d '[:space:]')
    [[ "$ipsaya" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}$ ]] || return 0      # IP tak terbaca: lewati
    list=$(fetch_ipx) || return 0                                      # daftar tak terbaca: lewati

    useexp=$(printf '%s\n' "$list" | awk -v ip="$ipsaya" '$1=="###" && $4==ip {print $3; exit}')
    today=$(date +%F)

    if [[ -n "$useexp" ]]; then
        echo "$(( ( $(date -d "$useexp" +%s) - $(date -d "$today" +%s) ) / 86400 )) Hari" > "$MASAAKTIF_FILE"
    else
        echo "0 Hari" > "$MASAAKTIF_FILE"
    fi

    if [[ -n "$useexp" && "$today" < "$useexp" ]]; then
        LICENSE_STATE="ok"
        serverV=$(curl -fsS --max-time 10 "${REPO}versi" 2>/dev/null)
        localV=$(cat "$VER_FILE" 2>/dev/null || echo 0)
        if [[ -n "$serverV" && "$serverV" != "$localV" ]]; then
            echo " [INFO] Versi baru tersedia ($serverV, terpasang $localV). Jalankan menu Update."
        fi
    else
        LICENSE_STATE="banned"
        show_banned
        install_detek
    fi
}

checking_sc

# Watchdog: hidupkan service yang mati (dilewati kalau VPS sedang dinyatakan banned)
if [[ "$LICENSE_STATE" != "banned" ]]; then
    for svc in xray haproxy nginx ws; do
        systemctl is-active --quiet "$svc" || systemctl restart "$svc"
    done
    if [[ -e /usr/bin/kyt ]]; then
        systemctl is-active --quiet kyt || systemctl restart kyt
    fi
fi
