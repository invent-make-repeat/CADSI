// Local agent-token test only: a fake Access JWKS (port 18797) that writes three test JWTs (person A, person B, no
// email claim) and a fake CAD "container" (port 18091) that counts every request it gets.
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import http from "node:http";
import fs from "node:fs";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "local", alg: "RS256", use: "sig" };
const iss = "http://127.0.0.1:18797";
const sign = (claims) => new SignJWT(claims).setProtectedHeader({ alg: "RS256", kid: "local" })
  .setIssuer(iss).setAudience("local-test-aud").setIssuedAt().setExpirationTime("1h").sign(privateKey);
const out = { a: await sign({ email: "person-a@example.invalid" }), b: await sign({ email: "person-b@example.invalid" }), noemail: await sign({ common_name: "svc.local" }) };
fs.writeFileSync("/tmp/cadsi-agenttest-jwts.json", JSON.stringify(out), { mode: 0o600 });
http.createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ keys: [jwk] })); }).listen(18797, "127.0.0.1");
let hits = 0;
http.createServer((q, r) => {
  if (q.url === "/__count") { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ hits })); return; }
  hits++; r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ fake_cad: true, path: q.url }));
}).listen(18091, "127.0.0.1");
console.log("fakes ready");
