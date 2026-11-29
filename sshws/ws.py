#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ws.py - proxy HTTP-Upgrade / WebSocket -> TCP (pengganti binary ws pihak ketiga)

Pakai:
    ws.py [--bind 0.0.0.0] [--plain] [-v] LISTEN:HOST:PORT [LISTEN:PORT ...]

Contoh (sama dengan susunan script-rifts):
    ws.py 10015:127.0.0.1:109 10012:127.0.0.1:1194

Cara kerja per koneksi:
  * klien kirim request HTTP (GET/POST/... + Upgrade: websocket)
        -> dibalas "HTTP/1.1 101 ..." lalu data berikutnya diteruskan mentah ke target
  * klien kirim CONNECT              -> dibalas "200 Connection Established"
  * klien langsung kirim data (mis. "SSH-2.0-...") -> langsung diteruskan
  * klien diam beberapa detik (server yang bicara duluan, mis. banner SSH)
        -> tersambung ke target dan banner diteruskan ke klien
  * request HTTP tambahan di awal aliran (payload [split]) ikut dibalas 101
    dan dibuang, tidak sampai ke target.

Teks status 101 dibaca dari /etc/handeling (baris 1 = teks, baris 2 = warna),
jadi menu "change-respon" tetap berfungsi.

Tidak ada koneksi ke server luar, tidak ada cek lisensi, tidak menulis file apa pun,
dan tidak butuh root (port di atas 1024).
"""
import argparse
import base64
import hashlib
import os
import asyncio
import logging
import re
import signal
import socket
import sys
import time

HANDELING = "/etc/handeling"
GUID = b"258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
METHODS = (b"GET ", b"POST ", b"PUT ", b"HEAD ", b"OPTIONS ", b"CONNECT ",
           b"PATCH ", b"DELETE ", b"TRACE ", b"PROPFIND ")
MAX_HEAD = 16 * 1024      # batas ukuran header HTTP
BUF = 64 * 1024           # ukuran baca
FIRST_WAIT = 3.0          # detik menunggu data pertama dari klien
HEAD_WAIT = 10.0          # detik menunggu header HTTP lengkap
CONNECT_TIMEOUT = 10.0    # detik menyambung ke target
GRACE = 10.0              # detik menunggu sisi lain setelah satu sisi selesai

log = logging.getLogger("ws")
_active = 0
_plain = False
_cache = {"t": 0.0, "text": b"Switching Protocols"}


HTTP_LINE = re.compile(rb"^[A-Za-z][A-Za-z_-]{1,19} \S+ HTTP/\d\.\d\r?\n")


def looks_http(data):
    return data.startswith(METHODS) or HTTP_LINE.match(data) is not None


def looks_resp(data):
    """Potongan 'HTTP/1.1 200 ...' palsu dari payload klien (dibuang)."""
    return data.lstrip(b" ").startswith(b"HTTP/")


def find_end(buf):
    """Cari akhir header. Return (akhir_header, awal_sisa) atau None."""
    i = buf.find(b"\r\n\r\n")
    j = buf.find(b"\n\n")
    hits = []
    if i != -1:
        hits.append((i, i + 4))
    if j != -1:
        hits.append((j, j + 2))
    return min(hits) if hits else None


def status_text():
    """Teks status 101 dari /etc/handeling (di-cache 5 detik)."""
    now = time.monotonic()
    if now - _cache["t"] < 5.0:
        return _cache["text"]
    text = b"Switching Protocols"
    try:
        with open(HANDELING, "r", encoding="utf-8", errors="replace") as f:
            lines = f.read().splitlines()
        msg = re.sub(r"[^\x20-\x7e]", "", lines[0]).strip()[:100] if lines else ""
        color = re.sub(r"[^A-Za-z0-9#]", "", lines[1])[:20] if len(lines) > 1 else ""
        if msg:
            if color and not _plain:
                msg = "<b><font color='%s'>%s</font></b>" % (color.lower(), msg)
            text = msg.encode("ascii", "replace")
    except (OSError, IndexError):
        pass
    _cache["t"] = now
    _cache["text"] = text
    return text


def response_for(head):
    if head.startswith(b"CONNECT "):
        return b"HTTP/1.1 200 Connection Established\r\n\r\n"
    m = re.search(rb"(?im)^Sec-WebSocket-Key:[ \t]*(\S+)", head)
    key = m.group(1) if m else base64.b64encode(os.urandom(16))
    acc = base64.b64encode(hashlib.sha1(key + GUID).digest())
    return (b"HTTP/1.1 101 " + status_text() +
            b"\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
            b"Sec-WebSocket-Accept: " + acc + b"\r\n\r\n")


def tune(writer):
    sock = writer.get_extra_info("socket")
    if sock is None:
        return
    try:
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_KEEPALIVE, 1)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPIDLE, 60)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPINTVL, 20)
        sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_KEEPCNT, 3)
    except (OSError, AttributeError):
        pass


async def read_head(reader, buf):
    """Baca sampai header HTTP lengkap. Return (header, sisa) atau (None, b'')."""
    while True:
        end = find_end(buf)
        if end:
            return buf[:end[0]], buf[end[1]:]
        if len(buf) > MAX_HEAD:
            return None, b""
        more = await asyncio.wait_for(reader.read(BUF), HEAD_WAIT)
        if not more:
            return None, b""
        buf += more


def close(writer):
    try:
        writer.close()
    except Exception:
        pass


async def target_to_client(treader, cwriter):
    try:
        while True:
            data = await treader.read(BUF)
            if not data:
                break
            cwriter.write(data)
            await cwriter.drain()
    except (OSError, asyncio.IncompleteReadError):
        pass
    finally:
        close(cwriter)          # target selesai -> tutup klien


async def client_to_target(creader, cwriter, twriter, first=b""):
    pending = b""
    filtering = True            # buang request HTTP tambahan di awal aliran
    try:
        while True:
            if first:
                data, first = first, b""    # sisa paket pertama ikut disaring
            else:
                data = await creader.read(BUF)
                if not data:
                    break
            if filtering:
                data = pending + data
                pending = b""
                while data and (looks_http(data) or looks_resp(data)):
                    end = find_end(data)
                    if end is None:
                        if len(data) <= MAX_HEAD:
                            pending, data = data, b""   # tunggu sisa header
                        else:
                            filtering = False           # bukan header, teruskan
                        break
                    if looks_http(data):
                        cwriter.write(response_for(data[:end[0]]))
                        await cwriter.drain()
                    data = data[end[1]:]
                else:
                    if data:
                        filtering = False               # data asli sudah mulai
            if not data:
                continue
            twriter.write(data)
            await twriter.drain()
    except (OSError, asyncio.IncompleteReadError):
        pass
    finally:
        try:
            if twriter.can_write_eof():
                twriter.write_eof()                     # klien selesai, target boleh selesai
        except (OSError, RuntimeError):
            pass


async def handle(creader, cwriter, thost, tport, max_conn):
    global _active
    if _active >= max_conn:
        close(cwriter)
        return
    _active += 1
    peer = cwriter.get_extra_info("peername")
    twriter = None
    try:
        tune(cwriter)
        try:
            buf = await asyncio.wait_for(creader.read(BUF), FIRST_WAIT)
            if not buf:
                return
        except asyncio.TimeoutError:
            buf = None          # klien diam: biarkan target bicara duluan

        if buf:
            log.debug("awal dari %s: %r", peer, buf[:300])
        reply = b""
        first = b""
        if buf is not None and looks_http(buf):
            head, rest = await read_head(creader, buf)
            if head is None:
                cwriter.write(b"HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n")
                return
            reply = response_for(head)
            first = rest        # bisa berisi request HTTP tambahan ([split]) -> disaring
            buf = b""

        try:
            treader, twriter = await asyncio.wait_for(
                asyncio.open_connection(thost, tport), CONNECT_TIMEOUT)
        except (OSError, asyncio.TimeoutError):
            log.warning("gagal menyambung ke %s:%s (dari %s)", thost, tport, peer)
            if reply:
                cwriter.write(b"HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\n\r\n")
            return
        tune(twriter)

        if reply:
            cwriter.write(reply)
            await cwriter.drain()
        if buf:
            twriter.write(buf)
            await twriter.drain()
        log.debug("sambung %s -> %s:%s", peer, thost, tport)

        t1 = asyncio.ensure_future(client_to_target(creader, cwriter, twriter, first))
        t2 = asyncio.ensure_future(target_to_client(treader, cwriter))
        done, pend = await asyncio.wait([t1, t2], return_when=asyncio.FIRST_COMPLETED)
        if pend:
            _, pend = await asyncio.wait(pend, timeout=GRACE)
            for t in pend:
                t.cancel()
            if pend:
                await asyncio.gather(*pend, return_exceptions=True)
    except (OSError, asyncio.TimeoutError, asyncio.IncompleteReadError):
        pass
    except asyncio.CancelledError:
        raise
    except Exception:
        log.exception("error tak terduga dari %s", peer)
    finally:
        _active -= 1
        close(cwriter)
        if twriter is not None:
            close(twriter)


def parse_map(spec):
    parts = spec.split(":")
    try:
        if len(parts) == 2:
            lport, thost, tport = int(parts[0]), "127.0.0.1", int(parts[1])
        elif len(parts) == 3:
            lport, thost, tport = int(parts[0]), parts[1], int(parts[2])
        else:
            raise ValueError
        if not (0 < lport < 65536 and 0 < tport < 65536 and thost):
            raise ValueError
    except ValueError:
        raise SystemExit("format salah: %r (pakai LISTEN:HOST:PORT atau LISTEN:PORT)" % spec)
    return lport, thost, tport


async def amain(args):
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)

    servers = []
    for spec in args.maps:
        lport, thost, tport = parse_map(spec)

        async def cb(r, w, h=thost, p=tport):
            await handle(r, w, h, p, args.max_conn)

        srv = await asyncio.start_server(cb, host=args.bind, port=lport,
                                         reuse_address=True, backlog=1024)
        servers.append(srv)
        log.warning("listen %s:%s -> %s:%s", args.bind, lport, thost, tport)

    await stop.wait()
    for s in servers:
        s.close()
    log.warning("berhenti")


def main():
    global _plain
    ap = argparse.ArgumentParser(description="Proxy HTTP-Upgrade/WebSocket -> TCP")
    ap.add_argument("maps", nargs="+", metavar="LISTEN:HOST:PORT")
    ap.add_argument("--bind", default="0.0.0.0", help="alamat bind (default 0.0.0.0)")
    ap.add_argument("--plain", action="store_true",
                    help="jangan bungkus teks status dengan <font color>")
    ap.add_argument("--max-conn", type=int, default=8000,
                    help="batas koneksi aktif (default 8000)")
    ap.add_argument("-v", "--verbose", action="store_true")
    args = ap.parse_args()
    _plain = args.plain
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.WARNING,
                        format="%(levelname)s %(message)s", stream=sys.stderr)
    try:
        asyncio.run(amain(args))
    except OSError as e:
        raise SystemExit("gagal membuka port: %s" % e)


if __name__ == "__main__":
    main()
    
