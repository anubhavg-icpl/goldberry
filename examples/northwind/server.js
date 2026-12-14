#!/usr/bin/env node
/**
 * Northwind Console example server: node:http, no dependencies.
 *
 *   node server.js [--port 4173]        (or PORT=4173)
 *
 * Serves public/ as static files (/ -> index.html) and api/*.json under /api/ (GET only).
 * `?fixture=<name>` adds <meta name="gb-fixture" content="<name>"> to the HTML head;
 * public/app.js reads it (fixture "empty" renders the alerts list empty).
 * `?gbxp=nav:B` is read by public/app.js and renders the sidebar variant B.
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const PUBLIC_DIR = path.join(__dirname, "public");
const API_DIR = path.join(__dirname, "api");
const PAGES = { "/": "index.html", "/alerts": "alerts.html", "/endpoints": "endpoints.html", "/settings": "settings.html" };
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function portFromArgs(argv) {
  const index = argv.indexOf("--port");
  if (index !== -1 && argv[index + 1]) return Number(argv[index + 1]);
  if (argv.some((arg) => arg.startsWith("--port="))) return Number(argv.find((arg) => arg.startsWith("--port=")).slice(7));
  return process.env.PORT ? Number(process.env.PORT) : 4173;
}

const send = (res, status, type, body) => {
  res.writeHead(status, { "content-type": type, "cache-control": "no-store" });
  res.end(body);
};

function htmlWithFixture(html, url) {
  const fixture = (url.searchParams.get("fixture") ?? "").trim();
  if (!/^[a-z0-9-]{0,32}$/.test(fixture)) return html;
  return html.replace("</head>", `<meta name="gb-fixture" content="${fixture}">\n</head>`);
}

function handler(req, res) {
  const url = new URL(req.url, "http://localhost");
  if (req.method !== "GET") return send(res, 405, "text/plain", "method not allowed");
  let file = null;
  if (PAGES[url.pathname]) file = path.join(PUBLIC_DIR, PAGES[url.pathname]);
  else if (url.pathname.startsWith("/api/")) file = path.join(API_DIR, path.basename(url.pathname));
  else if (url.pathname.startsWith("/public/")) file = path.join(PUBLIC_DIR, path.normalize(url.pathname.slice(8)));
  if (!file || !(file.startsWith(PUBLIC_DIR) || file.startsWith(API_DIR)) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    return send(res, 404, "text/plain", "not found");
  }
  const body = fs.readFileSync(file);
  const type = TYPES[path.extname(file)] ?? "application/octet-stream";
  send(res, 200, type, type.startsWith("text/html") ? htmlWithFixture(body.toString("utf8"), url) : body);
}

const port = portFromArgs(process.argv.slice(2));
const server = http.createServer(handler);
server.on("error", (err) => {
  if (err.code === "EADDRINUSE") console.error(`port ${port} is already in use`);
  else console.error(err.message);
  process.exit(1);
});
server.listen(port, "127.0.0.1", () => {
  console.log(`northwind console listening on http://localhost:${port}`);
});
