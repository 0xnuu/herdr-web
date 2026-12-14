#!/usr/bin/env node
/**
 * relay-daemon.js — Mac mini 端代理
 *
 * 连接远程 relay 服务器，等待 client 连入后：
 * 1. 向本地 ttyd 获取 token
 * 2. 建立到本地 ttyd 的 WebSocket
 * 3. 在 client ↔ ttyd 之间双向转发二进制帧
 */

const WebSocket = require("ws");
const http = require("http");

function requiredEnv(name) {
  const value = (process.env[name] || "").trim();
  if (!value) {
    throw new Error(`${name} is required`);
  }
  return value;
}

// --- 配置 ---
const RELAY_URL = requiredEnv("RELAY_URL");
const SESSION_ID = requiredEnv("SESSION_ID");
const TTYD_HOST = process.env.TTYD_HOST || "127.0.0.1";
const TTYD_PORT = process.env.TTYD_PORT || "7681";
const TTYD_USER = process.env.TTYD_USER || process.env.USER || "";
const TTYD_PASS = requiredEnv("TTYD_PASS");
const RECONNECT_MS = 3000;

if (!TTYD_USER) {
  throw new Error("TTYD_USER is required when USER is not set");
}
if (!RELAY_URL.startsWith("wss://") && process.env.ALLOW_INSECURE_RELAY !== "1") {
  throw new Error("RELAY_URL must use wss:// unless ALLOW_INSECURE_RELAY=1 is set");
}
if (SESSION_ID.length < 16 && process.env.ALLOW_WEAK_SESSION_ID !== "1") {
  throw new Error("SESSION_ID must be at least 16 characters");
}

const TTYD_BASE = `http://${TTYD_HOST}:${TTYD_PORT}`;
const TTYD_AUTH = "Basic " + Buffer.from(`${TTYD_USER}:${TTYD_PASS}`).toString("base64");

let relayWs = null;
let ttydWs = null;
let authenticated = false;

function log(msg) {
  console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);
}

// --- 获取 ttyd token ---
function fetchTtydToken() {
  return new Promise((resolve, reject) => {
    const url = `${TTYD_BASE}/token`;
    const req = http.get(url, { headers: { Authorization: TTYD_AUTH } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          const data = JSON.parse(body);
          if (data.token) resolve(data.token);
          else reject(new Error("no token in response"));
        } catch (e) {
          reject(e);
        }
      });
    });
    req.on("error", reject);
    req.setTimeout(5000, () => { req.destroy(); reject(new Error("timeout")); });
  });
}

// --- 连接本地 ttyd ---
function connectTtyd(token, cols, rows) {
  return new Promise((resolve, reject) => {
    const url = `ws://${TTYD_HOST}:${TTYD_PORT}/ws`;
    const ws = new WebSocket(url, ["tty"], {
      headers: { Authorization: TTYD_AUTH },
    });
    ws.binaryType = "arraybuffer";

    ws.on("open", () => {
      // 发送认证
      ws.send(JSON.stringify({ AuthToken: token, columns: cols, rows: rows }));
      log(`ttyd connected (${cols}x${rows})`);
      resolve(ws);
    });

    ws.on("error", (e) => {
      log(`ttyd error: ${e.message}`);
      reject(e);
    });

    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("ttyd connect timeout"));
    }, 5000);

    ws.on("open", () => clearTimeout(timer));
  });
}

// --- 连接 relay ---
function connectRelay() {
  const url = `${RELAY_URL}?sid=${SESSION_ID}&role=daemon`;
  log(`connecting to relay: ${RELAY_URL}`);

  relayWs = new WebSocket(url);
  relayWs.binaryType = "arraybuffer";
  authenticated = false;

  relayWs.on("open", () => {
    log("relay connected, waiting for client...");
  });

  relayWs.on("message", async (data) => {
    // 来自 client 的消息
    const raw = Buffer.isBuffer(data) ? data : Buffer.from(data);

    if (!authenticated) {
      // 第一条消息应该是 client 发来的 {AuthToken, columns, rows}
      // 但 client 不知道 ttyd token，所以我们用自己的
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.columns && msg.rows) {
          log(`client auth received: ${msg.columns}x${msg.rows}`);
          const token = await fetchTtydToken();
          ttydWs = await connectTtyd(token, msg.columns, msg.rows);
          authenticated = true;

          // ttyd → relay (→ client)
          ttydWs.on("message", (ttydData) => {
            if (relayWs && relayWs.readyState === WebSocket.OPEN) {
              relayWs.send(ttydData);
            }
          });

          ttydWs.on("close", (code) => {
            log(`ttyd disconnected (code=${code})`);
            authenticated = false;
            ttydWs = null;
          });

          return;
        }
      } catch (_) {
        // 不是 JSON，可能是二进制数据（client 先发了输入）
      }
    }

    // 认证后：client → ttyd 转发
    if (ttydWs && ttydWs.readyState === WebSocket.OPEN) {
      ttydWs.send(raw);
    }
  });

  relayWs.on("close", (code, reason) => {
    log(`relay disconnected (code=${code}, reason=${reason})`);
    cleanup();
    setTimeout(connectRelay, RECONNECT_MS);
  });

  relayWs.on("error", (e) => {
    log(`relay error: ${e.message}`);
  });
}

function cleanup() {
  if (ttydWs) {
    try { ttydWs.close(); } catch (_) {}
    ttydWs = null;
  }
  authenticated = false;
}

// --- 启动 ---
log(`Relay daemon starting`);
log(`  relay:  ${RELAY_URL}`);
log("  session: configured");
log(`  ttyd:   ${TTYD_BASE}`);

// 先验证 ttyd 可达
fetchTtydToken()
  .then(() => {
    log("ttyd reachable");
    connectRelay();
  })
  .catch((e) => {
    log(`ERROR: ttyd unreachable: ${e.message}`);
    log(`Make sure ttyd is running on ${TTYD_BASE}`);
    process.exit(1);
  });
