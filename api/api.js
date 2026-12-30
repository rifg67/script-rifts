const express = require("express");
const { exec, execFile } = require("child_process");
const app = express();
const PORT = 5888;

// Middleware untuk parsing query string
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// Fungsi untuk parsing output shell ke JSON
function parseSSHOutput(output) {
    const extract = (pattern) => {
        const match = output.match(pattern);
        return match ? match[1].trim() : "";
    };

    return {
        username: extract(/Remark\s+:\s+(\S+)/),
        password: extract(/Password\s+:\s+(\S+)/),
        ip_limit: extract(/Limit Ip\s+:\s+(.+)/),
        domain: extract(/Domain\s+:\s+(\S+)/),
        ns_domain: extract(/Ns Domain\s+:\s+(.+)/),
		pubkey: extract(/Pub Key\s+:\s+(.+)/),
	    isp: extract(/ISP\s+:\s+(.+)/),
        expired: extract(/Expiry in\s+:\s+(.+)/),
		uuid: extract(/Key\s+:\s+(.+)/),
		quota: extract(/Limit Quota\s+:\s+(.+)/),
		vmess_tls_link: extract(/Link TLS\s+:\s+(.+)/),
		vmess_nontls_link: extract(/Link WS\s+:\s+(.+)/),
		vmess_grpc_link: extract(/Link GRPC\s+:\s+(.+)/),
		vless_tls_link: extract(/Link TLS\s+:\s+(.+)/),
		vless_nontls_link: extract(/Link WS\s+:\s+(.+)/),
		vless_grpc_link: extract(/Link GRPC\s+:\s+(.+)/),
		trojan_tls_link: extract(/Link TLS\s+:\s+(.+)/),
		trojan_nontls_link1: extract(/Link WS\s+:\s+(.+)/),
		trojan_grpc_link: extract(/Link GRPC\s+:\s+(.+)/),
		ss_link_nontls: extract(/Link WS\s+:\s+(.+)/),
		ss_link_ws: extract(/Link TLS\s+:\s+(.+)/),
		ss_link_grpc: extract(/Link GRPC\s+:\s+(.+)/),
    };
}

const AUTH_KEY = process.env.AUTH_KEY;

// ===== KEAMANAN: auth + validasi input untuk SEMUA endpoint =====
// (sebelumnya /renewssh tanpa auth dan parameter masuk langsung ke shell)
const SAFE = {
    user: /^[A-Za-z0-9]{1,32}$/,
    password: /^[A-Za-z0-9._@%+=,][A-Za-z0-9._@%+=,-]{0,63}$/,
    exp: /^\d{1,5}$/,
    quota: /^\d{1,6}$/,
    iplimit: /^\d{1,4}$/,
    type: /^(vmess|vless|trojan|ssh)$/
};
app.use((req, res, next) => {
    if (!AUTH_KEY || req.query.auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }
    for (const k of Object.keys(SAFE)) {
        if (req.query[k] !== undefined && !SAFE[k].test(String(req.query[k]))) {
            return res.status(400).json({ status: "error", message: `Parameter ${k} tidak valid` });
        }
    }
    next();
});

// ===== NOTIFIKASI DETAIL AKUN KE BOT PRIVATE (ditambahkan) =====
// Setiap create/trial/renew yang sukses (lewat API / bot seller) ikut mengirim
// detail akun ke bot private admin, supaya admin selalu punya salinannya.
// Sumber token + chat id: /etc/bot/.bot.db (baris: "#bot# TOKEN CHATID"),
// sama seperti yang dipakai script menu. Gagal kirim tidak mengganggu respons API.
const https = require("https");
const fs = require("fs");

function escHtml(v) {
    return String(v).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function adminTargets() {
    try {
        return fs.readFileSync("/etc/bot/.bot.db", "utf8")
            .split("\n")
            .filter((l) => l.startsWith("#bot# "))
            .map((l) => l.trim().split(/\s+/))
            .filter((p) => p.length >= 3)
            .map((p) => ({ key: p[1], chat: p[2] }));
    } catch (e) {
        return [];
    }
}

function sendTelegram(key, chat, text) {
    const body = new URLSearchParams({
        chat_id: chat,
        text: text,
        parse_mode: "HTML",
        disable_web_page_preview: "1"
    }).toString();
    const r = https.request({
        hostname: "api.telegram.org",
        path: `/bot${key}/sendMessage`,
        method: "POST",
        headers: {
            "Content-Type": "application/x-www-form-urlencoded",
            "Content-Length": Buffer.byteLength(body)
        }
    });
    r.setTimeout(8000, () => r.destroy());
    r.on("error", () => {});
    r.on("response", (resp) => resp.resume());
    r.write(body);
    r.end();
}

function notifyAccount(action, d) {
    const first = (...v) => v.find((x) => x && String(x).trim() !== "") || "";
    const rows = [
        ["Username", d.username],
        ["Password", d.password],
        ["UUID/Key", d.uuid],
        ["Limit IP", d.ip_limit],
        ["Limit Quota", d.quota],
        ["Domain", d.domain],
        ["ISP", d.isp],
        ["Expired", d.expired]
    ];
    let text = `<b>DETAIL AKUN (${escHtml(action.toUpperCase())})</b>\n<code>------------------------------</code>\n`;
    for (const [k, v] of rows) {
        if (v && String(v).trim() !== "") text += `<b>${k}</b> : <code>${escHtml(v)}</code>\n`;
    }
    const links = [
        ["Link TLS", first(d.vmess_tls_link, d.vless_tls_link, d.trojan_tls_link)],
        ["Link WS", first(d.vmess_nontls_link, d.vless_nontls_link, d.trojan_nontls_link1)],
        ["Link GRPC", first(d.vmess_grpc_link, d.vless_grpc_link, d.trojan_grpc_link)]
    ];
    for (const [k, v] of links) {
        if (v) text += `\n<b>${k}</b>\n<code>${escHtml(v)}</code>\n`;
    }
    if (text.length > 3900) text = text.slice(0, 3900) + "\n...";
    for (const t of adminTargets()) sendTelegram(t.key, t.chat, text);
}

// Bungkus res.json untuk route /create*, /trial*, /renew* (setelah auth lolos)
app.use((req, res, next) => {
    if (/^\/(create|trial|renew)/.test(req.path)) {
        const orig = res.json.bind(res);
        res.json = (body) => {
            try {
                if (body && body.status === "success" && body.data && body.data.username) {
                    notifyAccount(req.path.slice(1), body.data);
                }
            } catch (e) { /* jangan ganggu respons API */ }
            return orig(body);
        };
    }
    next();
});

app.get("/createssh", (req, res) => {
    const { user, password, exp, iplimit, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !password || !exp || !iplimit) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash create_ssh.sh ${user} ${password} ${iplimit} ${exp}`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const sshData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun SSH berhasil dibuat untuk ${sshData.username}`,
            data: sshData
        });
    });
});

app.get("/createvmess", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !quota || !iplimit) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash create_vmess.sh ${user} ${exp} ${iplimit} ${quota} `, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const vmessData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Vmess berhasil dibuat untuk ${vmessData.username}`,
            data: vmessData
        });
    });
});

app.get("/createvless", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !quota || !iplimit) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash create_vless.sh ${user} ${exp} ${iplimit} ${quota} `, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const vlessData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Vless berhasil dibuat untuk ${vlessData.username}`,
            data: vlessData
        });
    });
});

app.get("/createtrojan", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !quota || !iplimit) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash create_trojan.sh ${user} ${exp} ${iplimit} ${quota} `, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const trojanData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Trojan berhasil dibuat untuk ${trojanData.username}`,
            data: trojanData
        });
    });
});

app.get("/createshadowsocks", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !quota || !iplimit) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash create_ss.sh ${user} ${exp} ${iplimit} ${quota} `, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const shadowsocksData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Shadowsocks berhasil dibuat untuk ${shadowsocksData.username}`,
            data: shadowsocksData
        });
    });
});

app.get("/trialssh", (req, res) => {
	const { auth } = req.query;
    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash trial_ssh.sh`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const sshData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Trial SSH berhasil dibuat untuk ${sshData.username}`,
            data: sshData
        });
    });
});

app.get("/trialvmess", (req, res) => {
	const { auth } = req.query;
    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash trial_vmess.sh`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const vmessData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Trial Vmess berhasil dibuat untuk ${vmessData.username}`,
            data: vmessData
        });
    });
});

app.get("/trialvless", (req, res) => {
	const { auth } = req.query;
    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash trial_vless.sh`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const vlessData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Trial Vless berhasil dibuat untuk ${vlessData.username}`,
            data: vlessData
        });
    });
});

app.get("/trialtrojan", (req, res) => {
	const { auth } = req.query;
    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash trial_trojan.sh`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const trojanData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Trial Trojan berhasil dibuat untuk ${trojanData.username}`,
            data: trojanData
        });
    });
});

app.get("/trialshadowsocks", (req, res) => {
	const { auth } = req.query;
    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash trial_ss.sh`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: stderr });
        }

        // Parsing output shell menjadi JSON
        const shadowsocksData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Akun Trial shadowsocks berhasil dibuat untuk ${shadowsocksData.username}`,
            data: shadowsocksData
        });
    });
});

app.get("/renewssh", (req, res) => {
    const { user, exp, iplimit, auth } = req.query;

    const cmd = `sudo bash /usr/bin/api-xwan/renew_ssh.sh ${user} ${iplimit} ${exp}`;

    exec(cmd, (error, stdout, stderr) => {
        if (error) {
            console.error("Error:", stderr);
            
            return res.json({ 
                status: "error", 
                message: stdout || stderr || "Gagal memperbarui akun SSH. Pastikan user masih ada." 
            });
        }

        
        try {
            const sshData = parseSSHOutput(stdout); 
            
            if (!sshData.username) {
                 console.error("Failed to parse SSH data from stdout:", stdout);
                 return res.status(500).json({ status: "error", message: "Failed to parse renew_ssh.sh output." });
            }

            return res.json({
                status: "success",
                message: `Renew SSH berhasil dibuat untuk ${sshData.username}`,
                data: sshData 
            });
        } catch (e) {
            console.error("Error parsing output in /renewssh:", e.message, "Output:", stdout);
            return res.status(500).json({
                status: "error",
                message: "Internal server error during renew output parsing."
            });
        }
    });
});

app.get("/renewvmess", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !iplimit || !quota) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash renew_vmess.sh ${user} ${exp} ${iplimit} ${quota}`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: "Gagal memperbarui akun VMESS. Pastikan user masih ada." });
        }

        // Parsing output shell menjadi JSON
        const vmessData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Renew Vmess berhasil dibuat untuk ${vmessData.username}`,
            data: vmessData
        });
    });
});

app.get("/renewvless", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !iplimit || !quota) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash renew_vless.sh ${user} ${exp} ${iplimit} ${quota}`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: "Gagal memperbarui akun VLESS. Pastikan user masih ada." });
        }

        // Parsing output shell menjadi JSON
        const vlessData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Renew Vless berhasil dibuat untuk ${vlessData.username}`,
            data: vlessData
        });
    });
});

app.get("/renewtrojan", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !iplimit || !quota) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash renew_trojan.sh ${user} ${exp} ${iplimit} ${quota}`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: "Gagal memperbarui akun TROJAN. Pastikan user masih ada." });
        }

        // Parsing output shell menjadi JSON
        const trojanData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Renew Trojan berhasil dibuat untuk ${trojanData.username}`,
            data: trojanData
        });
    });
});

app.get("/renewshadowsocks", (req, res) => {
    const { user, exp, iplimit, quota, auth } = req.query;

    // Validasi autentikasi
    if (!AUTH_KEY) {
        return res.status(500).json({ status: "error", message: "AUTH_KEY not set" });
    }

    if (auth !== AUTH_KEY) {
        return res.status(403).json({ status: "error", message: "Unauthorized" });
    }


    // Validasi input
    if (!user || !exp || !iplimit || !quota) {
        return res.status(400).json({ status: "error", message: "Missing parameters" });
    }

    // Eksekusi skrip shell untuk membuat akun SSH
    exec(`bash renew_ss.sh ${user} ${exp} ${iplimit} ${quota}`, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: "Gagal memperbarui akun Shadowsocks. Pastikan user masih ada." });
        }

        // Parsing output shell menjadi JSON
        const shadowsocksData = parseSSHOutput(stdout);

        res.json({
            status: "success",
            message: `Renew Shadowsocks berhasil dibuat untuk ${shadowsocksData.username}`,
            data: shadowsocksData
        });
    });
});

// Menjalankan server
// ===== Hapus akun (dipakai fitur ganti protokol di bot) =====
app.get("/deleteaccount", (req, res) => {
    const { type, user } = req.query;
    if (!type || !user) {
        return res.status(400).json({ status: "error", message: "Parameter tidak lengkap" });
    }
    // execFile + array argumen: tidak lewat shell
    execFile("bash", ["delete_account.sh", type, user], { timeout: 30000 }, (error, stdout, stderr) => {
        if (error) {
            return res.json({ status: "error", message: (stdout || stderr || "Gagal menghapus akun").toString().trim() });
        }
        res.json({ status: "success", message: "Akun dihapus" });
    });
});

// ===== SERVER: HTTPS + HTTP polos (hanya masa transisi) =====
// Satu port (PORT) melayani dua protokol, dibedakan dari byte pertama koneksi:
//   0x16 = TLS (HTTPS), selain itu = HTTP polos.
//   API_PLAIN_HTTP=1 (default): HTTP polos masih diterima, supaya bot lama (http://) tidak langsung putus.
//   API_PLAIN_HTTP=0          : hanya HTTPS; koneksi HTTP polos langsung ditutup. Setel ini setelah bot pindah ke https://.
// Sertifikat: sertifikat domain VPS (/etc/xray/xray.crt + xray.key), bisa diganti lewat API_TLS_CERT / API_TLS_KEY.
// Dibaca ulang berkala, jadi perpanjangan otomatis dari acme.sh terpakai tanpa restart.
const _fs = require("fs");
const _net = require("net");
const _http = require("http");
const _https = require("https");
const TLS_CERT = process.env.API_TLS_CERT || "/etc/xray/xray.crt";
const TLS_KEY = process.env.API_TLS_KEY || "/etc/xray/xray.key";
const PLAIN_HTTP = process.env.API_PLAIN_HTTP !== "0";
const CERT_RELOAD_MS = parseInt(process.env.API_CERT_RELOAD_MS || "", 10) || 6 * 60 * 60 * 1000;
const SNIFF_TIMEOUT_MS = parseInt(process.env.API_SNIFF_TIMEOUT_MS || "", 10) || 10000;

function loadTls() {
    return { cert: _fs.readFileSync(TLS_CERT), key: _fs.readFileSync(TLS_KEY), minVersion: "TLSv1.2" };
}

let httpsServer = null;
try {
    httpsServer = _https.createServer(loadTls(), app);
    setInterval(() => {
        try { httpsServer.setSecureContext(loadTls()); }
        catch (e) { console.error(`[PERINGATAN] gagal membaca ulang sertifikat: ${e.message}`); }
    }, CERT_RELOAD_MS).unref();
} catch (e) {
    console.error(`[ERROR] sertifikat TLS tidak bisa dibaca (${TLS_CERT}): ${e.message}`);
}

if (!httpsServer && !PLAIN_HTTP) {
    console.error("[FATAL] HTTPS tidak tersedia dan API_PLAIN_HTTP=0, API tidak dijalankan.");
    process.exit(1);
}
if (!httpsServer) {
    console.error("[PERINGATAN] API berjalan HANYA dengan HTTP polos: kunci auth dan data akun terlihat di jaringan.");
}

let lastPlainWarn = 0;
const plainServer = _http.createServer((req, res) => {
    const now = Date.now();
    if (now - lastPlainWarn > 60000) {
        lastPlainWarn = now;
        console.warn(`[PERINGATAN] request HTTP polos dari ${req.socket.remoteAddress}: pindahkan klien ke https://`);
    }
    app(req, res);
});

const server = _net.createServer((socket) => {
    socket.on("error", () => {});
    // klien yang tidak mengirim apa-apa dalam beberapa detik ditutup
    socket.setTimeout(SNIFF_TIMEOUT_MS, () => socket.destroy());
    socket.once("data", (chunk) => {
        socket.setTimeout(0);
        socket.pause();
        socket.unshift(chunk);
        const isTls = chunk[0] === 0x16;
        const target = isTls ? httpsServer : (PLAIN_HTTP ? plainServer : null);
        if (!target) { socket.destroy(); return; }
        target.emit("connection", socket);
        process.nextTick(() => socket.resume());
    });
});

server.listen(PORT, "0.0.0.0", () => {
    console.log(`Server berjalan di port ${PORT} (HTTPS: ${httpsServer ? "aktif" : "TIDAK aktif"}, HTTP polos: ${PLAIN_HTTP ? "aktif" : "mati"})`);
});
// ===== END SERVER =====
