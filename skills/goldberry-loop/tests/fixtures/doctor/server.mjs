// Tiny app for the doctor tests: node server.mjs --port N
//   /        the ready page: the text "Northwind is ready" and #app.shell
//   /login   a page without the marker (what a signed-out visitor gets)
//   /error   500
//   /forms   id and class attributes in every quoting style, for the simple-selector matcher
import http from "node:http";

const args = process.argv.slice(2);
const port = Number(args[args.indexOf("--port") + 1] ?? 4173);
const page = (body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Northwind</title></head><body>${body}</body></html>`;
const ROUTES = {
  "/": [200, page('<main id="app" class="shell main"><h1>Northwind is ready</h1><button type="button">Go</button></main>')],
  "/login": [200, page('<form name="login"><label>User <input name="user"></label><button>Sign in</button></form>')],
  "/error": [500, "boom"],
  "/forms": [200, page("<div id='one' class='a b'><span id=two class=\"c\">t</span><INPUT></div>")],
};

http.createServer((req, res) => {
  const [status, body] = ROUTES[new URL(req.url, "http://localhost").pathname] ?? [404, "not found"];
  res.writeHead(status, { "content-type": status === 500 ? "text/plain" : "text/html; charset=utf-8" });
  res.end(body);
}).listen(port, "127.0.0.1", () => console.log(`listening on ${port}`));
