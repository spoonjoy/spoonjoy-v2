type Fetch = typeof fetch;

export interface GitHubSignIn {
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
  GITHUB_APP_PRIVATE_KEY?: string;
  GITHUB_TOKEN?: string;
}

export const canSignIn = (env: GitHubSignIn) => Boolean(
  env.GITHUB_APP_CLIENT_ID || env.GITHUB_APP_INSTALLATION_ID || env.GITHUB_APP_PRIVATE_KEY || env.GITHUB_TOKEN,
);

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replace(/\+/g, "-")
  .replace(/\//g, "_")
  .replace(/=+$/, "");

function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let remaining = length; remaining > 0; remaining = Math.floor(remaining / 0x100)) {
    bytes.unshift(remaining & 0xff);
  }
  return [0x80 | bytes.length, ...bytes];
}

function der(tag: number, content: Uint8Array) {
  const length = derLength(content.length);
  const encoded = new Uint8Array(1 + length.length + content.length);
  encoded[0] = tag;
  encoded.set(length, 1);
  encoded.set(content, 1 + length.length);
  return encoded;
}

function joinBytes(...parts: Uint8Array[]) {
  const joined = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    joined.set(part, offset);
    offset += part.length;
  }
  return joined;
}

function privateKeyBytes(pem: string) {
  const match = /^-----BEGIN (PRIVATE KEY|RSA PRIVATE KEY)-----([\s\S]+?)-----END \1-----$/.exec(pem.trim());
  if (!match) throw new Error("GITHUB_APP_PRIVATE_KEY must be an RSA private key in PKCS#1 or PKCS#8 PEM format");
  const key = Uint8Array.from(atob(match[2].replace(/\s/g, "")), (character) => character.charCodeAt(0));
  if (match[1] === "PRIVATE KEY") return key;
  const algorithm = der(0x30, joinBytes(
    der(0x06, Uint8Array.of(0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01)),
    der(0x05, new Uint8Array()),
  ));
  return der(0x30, joinBytes(
    Uint8Array.of(0x02, 0x01, 0x00),
    algorithm,
    der(0x04, key),
  ));
}

async function appToken(env: GitHubSignIn, fetchImpl: Fetch) {
  const { GITHUB_APP_CLIENT_ID: clientId, GITHUB_APP_INSTALLATION_ID: installationId, GITHUB_APP_PRIVATE_KEY: privateKey } = env;
  if (!clientId || !installationId || !privateKey) throw new Error("GitHub App credentials are incomplete");

  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", privateKeyBytes(privateKey), algorithm, false, ["sign"]);
  const seconds = Math.floor(Date.now() / 1000);
  const encode = (value: string) => new TextEncoder().encode(value);
  const claims = { iat: seconds - 60, exp: seconds + 540, iss: clientId };
  const unsigned = [{ alg: "RS256", typ: "JWT" }, claims]
    .map((part) => base64Url(encode(JSON.stringify(part))))
    .join(".");
  const signature = base64Url(new Uint8Array(await crypto.subtle.sign(algorithm.name, key, encode(unsigned))));
  const response = await fetchImpl(`https://api.github.com/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + unsigned + "." + signature,
      "User-Agent": "spoonjoy-uptime-monitor",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) throw new Error(`GitHub app token request returned ${response.status}${limits(response.headers)}`);
  const result = (await response.json()) as { token?: unknown };
  if (typeof result.token !== "string" || !result.token) throw new Error("GitHub app token response has no token");
  return result.token;
}

/** Which of GitHub's limits refused a request, if one did. */
function limits(headers: Headers) {
  const wait = headers.get("retry-after");
  if (wait) return `, asking to wait ${wait} s`;
  if (headers.get("x-ratelimit-remaining") !== "0") return "";
  const limit = headers.get("x-ratelimit-limit");
  const resetHeader = headers.get("x-ratelimit-reset");
  const reset = resetHeader ? Number(resetHeader) : Number.NaN;
  const renewal = Number.isFinite(reset) ? ` until ${new Date(reset * 1000).toISOString()}` : "";
  return `, with none of its ${limit ?? "unknown"} requests left${renewal}`;
}

export class GitHub {
  signedInAs = "";
  private token?: string;
  private readonly env: GitHubSignIn;

  constructor(
    private readonly repository: string,
    signIn: string | GitHubSignIn,
    private readonly fetchImpl: Fetch,
  ) {
    this.env = typeof signIn === "string" ? { GITHUB_TOKEN: signIn } : signIn;
  }

  private async signIn() {
    const hasAppSettings = Boolean(
      this.env.GITHUB_APP_CLIENT_ID || this.env.GITHUB_APP_INSTALLATION_ID || this.env.GITHUB_APP_PRIVATE_KEY,
    );
    let why = hasAppSettings ? "GitHub App credentials are incomplete" : "GitHub App credentials are not configured";
    if (hasAppSettings) {
      try {
        this.token = await appToken(this.env, this.fetchImpl);
        this.signedInAs = "the app";
        return this.token;
      } catch (error) {
        why = `the app couldn't sign in: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    if (!this.env.GITHUB_TOKEN) throw new Error(`Can't sign in to GitHub: ${why}, and GITHUB_TOKEN is not set`);
    this.signedInAs = `the shared token, because ${why}`;
    return this.env.GITHUB_TOKEN;
  }

  async request<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
    this.token ??= await this.signIn();
    // Called on its own, not as this.fetchImpl(...): Workers' fetch throws "Illegal invocation" as a method.
    const { fetchImpl } = this;
    const response = await fetchImpl(`https://api.github.com/repos/${this.repository}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "User-Agent": "spoonjoy-uptime-monitor",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      throw new Error(`GitHub ${method} ${path} returned ${response.status}${limits(response.headers)}, signed in as ${this.signedInAs}`);
    }
    return response.status === 204 ? null : ((await response.json()) as T);
  }
}
