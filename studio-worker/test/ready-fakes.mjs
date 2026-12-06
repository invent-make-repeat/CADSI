// Local readiness-wait test only: a fake Access JWKS (port 18807) that writes one test JWT.
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import http from "node:http";
import fs from "node:fs";
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = { ...(await exportJWK(publicKey)), kid: "local", alg: "RS256", use: "sig" };
const iss = "http://127.0.0.1:18807";
const token = await new SignJWT({ email: "person-a@example.invalid" }).setProtectedHeader({ alg: "RS256", kid: "local" })
  .setIssuer(iss).setAudience("local-test-aud").setIssuedAt().setExpirationTime("1h").sign(privateKey);
fs.writeFileSync("/tmp/cadsi-readytest-jwts.json", JSON.stringify({ a: token }), { mode: 0o600 });
http.createServer((q, r) => { r.setHeader("content-type", "application/json"); r.end(JSON.stringify({ keys: [jwk] })); }).listen(18807, "127.0.0.1");
console.log("ready-fakes ready");
