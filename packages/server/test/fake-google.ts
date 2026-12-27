import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { exportJWK, generateKeyPair, SignJWT } from "jose";

export interface FakeAccount {
  sub: string;
  email: string;
  name?: string;
}

/**
 * A stand-in for Google that signs in whoever `account` is set to, without
 * showing a page. It lets the tests run the real sign-in code.
 */
export async function startFakeGoogle(clientId: string) {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const wrongKey = (await generateKeyPair("RS256")).privateKey;
  const codes = new Map<string, { nonce: string; account: FakeAccount }>();
  const google = {
    issuer: "",
    account: { sub: "", email: "" } as FakeAccount,
    /** Makes the next sign-in go wrong. */
    fault: undefined as "cancel" | "wrong key" | "wrong nonce" | undefined,
    close: () => server.close(),
  };

  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, google.issuer);
    const json = (body: unknown) =>
      res.setHeader("Content-Type", "application/json").end(JSON.stringify(body));

    switch (url.pathname) {
      case "/.well-known/openid-configuration":
        return json({
          issuer: google.issuer,
          authorization_endpoint: `${google.issuer}/authorize`,
          token_endpoint: `${google.issuer}/token`,
          jwks_uri: `${google.issuer}/keys`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
        });

      case "/keys":
        return json({ keys: [{ ...(await exportJWK(publicKey)), alg: "RS256", kid: "1" }] });

      case "/authorize": {
        const back = new URL(url.searchParams.get("redirect_uri")!);
        back.searchParams.set("state", url.searchParams.get("state")!);
        if (google.fault === "cancel") {
          back.searchParams.set("error", "access_denied");
        } else {
          const code = crypto.randomUUID();
          codes.set(code, { nonce: url.searchParams.get("nonce")!, account: google.account });
          back.searchParams.set("code", code);
        }
        return res.writeHead(302, { Location: back.href }).end();
      }

      case "/token": {
        let body = "";
        for await (const chunk of req) body += chunk;
        const code = new URLSearchParams(body).get("code")!;
        const { nonce, account } = codes.get(code)!;
        codes.delete(code);
        const idToken = await new SignJWT({
          ...account,
          nonce: google.fault === "wrong nonce" ? "something else" : nonce,
        })
          .setProtectedHeader({ alg: "RS256", kid: "1" })
          .setIssuer(google.issuer)
          .setAudience(clientId)
          .setIssuedAt()
          .setExpirationTime("5m")
          .sign(google.fault === "wrong key" ? wrongKey : privateKey);
        return json({ access_token: "unused", token_type: "Bearer", id_token: idToken });
      }

      default:
        return res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  google.issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return google;
}
