// Local library-parts test only: a counting proxy in front of the local CAD SI CAD container (Docker), so the test can
// show which steps reach the CAD server. 18093 -> 18092; GET /__count answers the number of requests passed through.
import http from "node:http";
let hits = 0, internal = 0;  // hits: CAD server API requests; internal: /__cadsi storage sync (the 90 s alarm)
http.createServer((q, r) => {
  if (q.url === "/__count") { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ hits, internal })); return; }
  if (q.url.startsWith("/__cadsi")) internal++; else hits++;
  const up = http.request({ host: "127.0.0.1", port: 18092, path: q.url, method: q.method, headers: q.headers }, (u) => { r.writeHead(u.statusCode, u.headers); u.pipe(r); });
  up.on("error", () => { r.statusCode = 502; r.end(); });
  q.pipe(up);
}).listen(18093, "127.0.0.1");
console.log("counter ready");
