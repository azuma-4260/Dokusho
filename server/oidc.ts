import { createHash } from "node:crypto";
import * as client from "openid-client";

type LoginAttempt = { state: string; nonce: string; verifier: string };

export function oidc(config: client.Configuration, origin: string) {
  const callback = new URL("/auth/callback", origin);
  if (callback.protocol !== "https:" || callback.origin !== origin) {
    throw new Error("HTTPS のオリジンを指定してください");
  }
  client.enableNonRepudiationChecks(config);

  return {
    issuer: config.serverMetadata().issuer,
    start() {
      const state = client.randomState();
      const nonce = client.randomNonce();
      const verifier = client.randomPKCECodeVerifier();
      const url = client.buildAuthorizationUrl(config, {
        scope: "openid",
        response_type: "code",
        redirect_uri: callback.href,
        state,
        nonce,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
      });
      return { url: url.href, state, nonce, verifier };
    },
    async finish(url: URL, attempt: LoginAttempt) {
      if (url.origin !== callback.origin || url.pathname !== callback.pathname ||
          url.username || url.password || url.hash) {
        throw new Error("コールバック先が一致しません");
      }
      const tokens = await client.authorizationCodeGrant(config, url, {
        expectedState: attempt.state,
        expectedNonce: attempt.nonce,
        pkceCodeVerifier: attempt.verifier,
        idTokenExpected: true,
      });
      const subject = tokens.claims()?.sub;
      if (!subject) throw new Error("本人の識別子がありません");
      return subject;
    },
  };
}
