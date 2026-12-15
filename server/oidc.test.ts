import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import test from "node:test";
import * as client from "openid-client";
import { oidc } from "./oidc.ts";

const origin = "https://reader.example";
const issuer = "https://identity.example";

test("OIDC の認証要求と応答を照合し、署名を検証して本人の識別子を返す", async () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const config = new client.Configuration({
    issuer,
    authorization_endpoint: issuer + "/authorize",
    token_endpoint: issuer + "/token",
    jwks_uri: issuer + "/keys",
  }, "reader", "fixture");
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  let nonce = "";
  let verifier = "";
  let validSignature = true;
  config[client.customFetch] = async (url, options) => {
    if (String(url) === issuer + "/keys") {
      return Response.json({ keys: [publicKey.export({ format: "jwk" })] });
    }
    assert.equal(String(url), issuer + "/token");
    const form = new URLSearchParams(String(options.body));
    assert.equal(form.get("redirect_uri"), origin + "/auth/callback");
    assert.equal(form.get("code_verifier"), verifier);
    const iat = Math.floor(Date.now() / 1000);
    const payload = encode({ iss: issuer, aud: "reader", sub: "owner", nonce, iat, exp: iat + 60 });
    const data = encode({ alg: "RS256" }) + "." + payload;
    const signature = sign("sha256", Buffer.from(validSignature ? data : "invalid"), privateKey);
    return Response.json({
      token_type: "Bearer", access_token: "fixture",
      id_token: data + "." + signature.toString("base64url"),
    });
  };

  const auth = oidc(config, origin);
  assert.equal(auth.issuer, issuer);
  const attempt = auth.start();
  ({ nonce, verifier } = attempt);
  const params = new URL(attempt.url).searchParams;
  assert.equal(params.get("code_challenge_method"), "S256");
  assert.equal(params.get("code_challenge"), await client.calculatePKCECodeChallenge(verifier));
  assert.equal(params.get("state"), attempt.state);
  assert.equal(params.get("nonce"), nonce);
  assert.equal(params.get("redirect_uri"), origin + "/auth/callback");
  const callback = new URL(origin + "/auth/callback?code=example&state=" + attempt.state);
  assert.equal(await auth.finish(callback, attempt), "owner");
  await assert.rejects(auth.finish(new URL(issuer + callback.pathname + callback.search), attempt));
  await assert.rejects(auth.finish(callback, { ...attempt, state: "unrelated" }));
  await assert.rejects(auth.finish(callback, { ...attempt, nonce: "unrelated" }));
  validSignature = false;
  await assert.rejects(auth.finish(callback, attempt));
});
