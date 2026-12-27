import * as oidc from "openid-client";
import type { GoogleConfig } from "./config.js";

/** What has to be remembered while the person is on Google's page. */
export interface PendingSignIn {
  state: string;
  nonce: string;
  codeVerifier: string;
}

export interface GoogleProfile {
  googleId: string;
  email: string;
  name: string | undefined;
}

export class GoogleSignIn {
  private client: Promise<oidc.Configuration> | undefined;

  constructor(
    private readonly config: GoogleConfig,
    private readonly redirectUri: string,
  ) {}

  /** The Google page to send the person to. */
  async begin(): Promise<{ url: URL; pending: PendingSignIn }> {
    const pending: PendingSignIn = {
      state: oidc.randomState(),
      nonce: oidc.randomNonce(),
      codeVerifier: oidc.randomPKCECodeVerifier(),
    };
    const url = oidc.buildAuthorizationUrl(await this.getClient(), {
      redirect_uri: this.redirectUri,
      scope: "openid email profile",
      state: pending.state,
      nonce: pending.nonce,
      code_challenge: await oidc.calculatePKCECodeChallenge(pending.codeVerifier),
      code_challenge_method: "S256",
      // Lets someone with several Google accounts choose one.
      prompt: "select_account",
    });
    return { url, pending };
  }

  /**
   * Turns the address Google sent the person back to into who they are.
   * Throws if the address or Google's signed answer doesn't check out.
   */
  async finish(callbackUrl: URL, pending: PendingSignIn): Promise<GoogleProfile> {
    const tokens = await oidc.authorizationCodeGrant(await this.getClient(), callbackUrl, {
      expectedState: pending.state,
      expectedNonce: pending.nonce,
      pkceCodeVerifier: pending.codeVerifier,
    });
    const claims = tokens.claims();
    if (!claims || typeof claims["email"] !== "string") {
      throw new Error("Google did not say who signed in");
    }
    return {
      googleId: claims.sub,
      email: claims["email"],
      name: typeof claims["name"] === "string" ? claims["name"] : undefined,
    };
  }

  /** Google's settings are fetched once, or again if that failed. */
  private getClient(): Promise<oidc.Configuration> {
    this.client ??= this.discover().catch((error: unknown) => {
      this.client = undefined;
      throw error;
    });
    return this.client;
  }

  private discover(): Promise<oidc.Configuration> {
    const issuer = new URL(this.config.issuer);
    return oidc.discovery(
      issuer,
      this.config.clientId,
      this.config.clientSecret,
      undefined,
      {
        execute: [
          // Checks Google's signature, which the library skips by default.
          oidc.enableNonRepudiationChecks,
          // Only the pretend Google in the tests uses plain http.
          ...(issuer.protocol === "http:" ? [oidc.allowInsecureRequests] : []),
        ],
      },
    );
  }
}
