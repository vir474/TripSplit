export interface Config {
  databaseUrl: string;
  /** The address people open in their browser, such as https://example.com. */
  appUrl: string;
  port: number;
  google: GoogleConfig;
}

export interface GoogleConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
}

export function readConfig(env: NodeJS.ProcessEnv): Config {
  const required = (name: string): string => {
    const value = env[name];
    if (!value) {
      throw new Error(`${name} is not set. See "Getting started" in the README.`);
    }
    return value;
  };

  const appUrl = new URL(required("APP_URL"));
  if (appUrl.href !== `${appUrl.origin}/`) {
    throw new Error("APP_URL must not have a path, such as https://example.com");
  }

  return {
    databaseUrl: required("DATABASE_URL"),
    appUrl: appUrl.origin,
    port: Number(env["PORT"] || 3000),
    google: {
      issuer: "https://accounts.google.com",
      clientId: required("GOOGLE_CLIENT_ID"),
      clientSecret: required("GOOGLE_CLIENT_SECRET"),
    },
  };
}
