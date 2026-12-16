const express = require("express");
const pino = require("pino");
const QRCode = require("qrcode");
const path = require("path");
const fs = require("fs");
const {
  default: makeWASocket,
  DisconnectReason,
  fetchLatestBaileysVersion,
  useMultiFileAuthState,
} = require("@whiskeysockets/baileys");

const PORT = Number(process.env.WHATSAPP_BRIDGE_PORT || 8001);
const FASTAPI_URL = (process.env.FASTAPI_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
const INTERNAL_SECRET = process.env.INTERNAL_BRIDGE_SECRET || "career-radar-internal";
const AUTH_DIR = path.join(__dirname, "auth_info");

const app = express();
app.use(express.json());

let sock = null;
let connectionStatus = "initializing";
let latestQrDataUrl = null;
let connectedUser = null;

function extractMessageText(msg) {
  const m = msg?.message;
  if (!m) return "";
  return (
    m.conversation ||
    m.extendedTextMessage?.text ||
    m.imageMessage?.caption ||
    m.documentMessage?.caption ||
    m.videoMessage?.caption ||
    ""
  ).trim();
}

async function startWhatsAppSocket() {
  fs.mkdirSync(AUTH_DIR, { recursive: true });
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const { version } = await fetchLatestBaileysVersion();

  sock = makeWASocket({
    version,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
    auth: state,
    browser: ["Career Radar", "Desktop", "1.0.0"],
  });

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", async (update) => {
    const { connection, lastDisconnect, qr } = update;

    if (qr) {
      connectionStatus = "qr_ready";
      latestQrDataUrl = await QRCode.toDataURL(qr);
      console.log("[WhatsApp Bridge] QR code ready for pairing.");
    }

    if (connection === "open") {
      connectionStatus = "connected";
      latestQrDataUrl = null;
      connectedUser = sock.user || null;
      console.log("[WhatsApp Bridge] Connected as:", connectedUser?.id || "linked device");
    } else if (connection === "close") {
      connectedUser = null;
      const statusCode = lastDisconnect?.error?.output?.statusCode;
      const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
      connectionStatus = shouldReconnect ? "reconnecting" : "logged_out";
      console.log("[WhatsApp Bridge] Connection closed. Reconnect:", shouldReconnect);
      if (shouldReconnect) {
        setTimeout(startWhatsAppSocket, 3000);
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;

    for (const msg of messages) {
      if (!msg.key || msg.key.fromMe) continue;
      const chatJid = msg.key.remoteJid || "";
      if (!chatJid || chatJid === "status@broadcast") continue;

      const text = extractMessageText(msg);
      if (!text) continue;

      let groupSubject = "";
      if (chatJid.endsWith("@g.us")) {
        try {
          const meta = await sock.groupMetadata(chatJid);
          groupSubject = meta?.subject || "";
        } catch {
          groupSubject = "";
        }
      }

      try {
        await fetch(`${FASTAPI_URL}/internal/ingest/whatsapp`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Internal-Secret": INTERNAL_SECRET,
          },
          body: JSON.stringify({
            message_id: msg.key.id || `${Date.now()}`,
            chat_jid: chatJid,
            is_group: chatJid.endsWith("@g.us"),
            group_subject: groupSubject,
            sender_name: msg.pushName || "Unknown",
            text,
            timestamp: Number(msg.messageTimestamp || Math.floor(Date.now() / 1000)),
          }),
        });
      } catch (err) {
        console.error("[WhatsApp Bridge] Failed to forward message to FastAPI:", err.message);
      }
    }
  });
}

app.get("/health", (_req, res) => {
  res.json({
    ok: true,
    status: connectionStatus,
    connected: connectionStatus === "connected",
    user: connectedUser,
  });
});

app.get("/qr", (_req, res) => {
  res.json({
    status: connectionStatus,
    connected: connectionStatus === "connected",
    user: connectedUser,
    qr_data_url: latestQrDataUrl,
  });
});

app.get("/groups", async (_req, res) => {
  if (!sock || connectionStatus !== "connected") {
    return res.status(409).json({ detail: "WhatsApp is not connected yet." });
  }
  try {
    const groupsMap = await sock.groupFetchAllParticipating();
    const groups = Object.values(groupsMap).map((g) => ({
      jid: g.id,
      subject: g.subject,
      participants_count: Array.isArray(g.participants) ? g.participants.length : 0,
    }));
    res.json({ groups });
  } catch (err) {
    res.status(500).json({ detail: err.message || "Failed to list WhatsApp groups" });
  }
});

app.post("/disconnect", async (_req, res) => {
  try {
    if (sock) {
      await sock.logout().catch(() => {});
    }
    fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    connectionStatus = "disconnected";
    latestQrDataUrl = null;
    connectedUser = null;
    setTimeout(startWhatsAppSocket, 1000);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ detail: err.message });
  }
});

app.listen(PORT, "127.0.0.1", () => {
  console.log(`[WhatsApp Bridge] Listening on http://127.0.0.1:${PORT}`);
  startWhatsAppSocket().catch((err) => {
    console.error("[WhatsApp Bridge] Startup error:", err);
  });
});