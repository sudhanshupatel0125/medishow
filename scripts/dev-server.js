const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");

const PORT = Number(process.env.PORT) || 3000;
const ROOT_DIR = path.resolve(__dirname, "..", "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon"
};

function getLanIpAddress() {
  const interfaces = os.networkInterfaces();
  const candidates = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        const lower = name.toLowerCase();
        const isVirtual =
          lower.includes("virtual") ||
          lower.includes("vmware") ||
          lower.includes("vbox") ||
          lower.includes("hyper-v") ||
          lower.includes("vethernet") ||
          lower.includes("wsl") ||
          lower.includes("docker");
        candidates.push({
          address: iface.address,
          name,
          priority: isVirtual ? 10 : lower.includes("wi-fi") || lower.includes("wlan") ? 1 : 2
        });
      }
    }
  }
  candidates.sort((a, b) => a.priority - b.priority);
  return candidates.length > 0 ? candidates[0].address : null;
}

function safeResolve(urlPath) {
  const cleanPath = decodeURIComponent(urlPath.split("?")[0]);
  const target = cleanPath === "/" ? "/index.html" : cleanPath;
  const resolved = path.normalize(path.join(ROOT_DIR, target));
  if (!resolved.startsWith(ROOT_DIR)) {
    return null;
  }
  return resolved;
}

const server = http.createServer((req, res) => {
  const reqUrl = req.url || "/";

  if (reqUrl.startsWith("/api/network-info")) {
    const lanIp = getLanIpAddress();
    const payload = {
      lanIp,
      port: PORT,
      lanUrl: lanIp ? `http://${lanIp}:${PORT}` : null,
      hostname: os.hostname()
    };
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store"
    });
    res.end(JSON.stringify(payload));
    return;
  }

  const filePath = safeResolve(reqUrl);
  if (!filePath) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.stat(filePath, (err, stats) => {
    if (err || !stats.isFile()) {
      // Fallback to index.html for unknown routes
      const fallback = path.join(ROOT_DIR, "index.html");
      fs.readFile(fallback, (fbErr, data) => {
        if (fbErr) {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.end(data);
      });
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    const contentType = MIME_TYPES[ext] || "application/octet-stream";
    fs.readFile(filePath, (readErr, data) => {
      if (readErr) {
        res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Internal Server Error");
        return;
      }
      res.writeHead(200, { "Content-Type": contentType });
      res.end(data);
    });
  });
});

server.listen(PORT, "0.0.0.0", () => {
  const lanIp = getLanIpAddress();
  const localUrl = `http://localhost:${PORT}`;
  const lanUrl = lanIp ? `http://${lanIp}:${PORT}` : null;

  console.log("\n==========================================");
  console.log("  Medical Stock Showcase Server Running");
  console.log("==========================================");
  console.log(`  Local URL : ${localUrl}`);
  if (lanUrl) {
    console.log(`  Phone/LAN : ${lanUrl}`);
  }
  console.log("==========================================\n");

  if (lanUrl) {
    try {
      const QRCode = require("qrcode");
      QRCode.toString(lanUrl, { type: "terminal", small: true }, (err, qrText) => {
        if (!err && qrText) {
          console.log("Scan this QR on your phone (same Wi-Fi):\n");
          console.log(qrText);
        }
      });
    } catch {
      // qrcode package optional for terminal preview
    }
  }
});
