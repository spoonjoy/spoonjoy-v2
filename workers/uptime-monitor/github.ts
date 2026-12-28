type Fetch = typeof fetch;

/** Who the Worker signs in to GitHub as: its own app, whose requests are counted apart from any person's, else the token. */
export interface GitHubSignIn {
  GITHUB_APP_CLIENT_ID?: string;
  GITHUB_APP_INSTALLATION_ID?: string;
  /** The app's private key as PKCS#8 PEM ("BEGIN PRIVATE KEY"), the only kind WebCrypto reads. GitHub gives PKCS#1. */
  GITHUB_APP_PRIVATE_KEY?: string;
  /** Fine-grained token of a person, whose hourly requests everything signed in as them shares. The fallback. */
  GITHUB_TOKEN?: string;
}

export const canSignIn = (env: GitHubSignIn) => Boolean(env.GITHUB_APP_PRIVATE_KEY || env.GITHUB_TOKEN);

const base64Url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** A token for the app's installation, good for an hour. */
async function appToken(env: GitHubSignIn, fetchImpl: Fetch) {
  const der = Uint8Array.from(atob(env.GITHUB_APP_PRIVATE_KEY!.replace(/-----[^-]+-----|\s/g, "")), (char) => char.charCodeAt(0));
  const algorithm = { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" };
  const key = await crypto.subtle.importKey("pkcs8", der, algorithm, false, ["sign"]);
  const seconds = Math.floor(Date.now() / 1000);
  const encode = (value: string) => new TextEncoder().encode(value);
  // Dated a minute back, because GitHub refuses one from the future.
  const claims = { iat: seconds - 60, exp: seconds + 540, iss: env.GITHUB_APP_CLIENT_ID };
  const unsigned = [{ alg: "RS256", typ: "JWT" }, claims].map((part) => base64Url(encode(JSON.stringify(part)))).join(".");
  const signature = base64Url(new Uint8Array(await crypto.subtle.sign(algorithm.name, key, encode(unsigned))));
  const response = await fetchImpl(`https://api.github.com/app/installations/${env.GITHUB_APP_INSTALLATION_ID}/access_tokens`, {
    method: "POST",
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${unsigned}.${signature}`,
      "User-Agent": "spoonjoy-uptime-monitor",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (!response.ok) throw new Error(`GitHub answered ${response.status}${limits(response.headers)}`);
  return ((await response.json()) as { token: string }).token;
}

/** Which of GitHub's limits refused a request, if one did. */
function limits(headers: Headers) {
  const wait = headers.get("retry-after");
  if (wait) return `, asking to wait ${wait} s`;
  if (headers.get("x-ratelimit-remaining") !== "0") return "";
  return `, with none of its ${headers.get("x-ratelimit-limit")} requests left until ${new Date(Number(headers.get("x-ratelimit-reset")) * 1000).toISOString()}`;
}

export class GitHub {
  /** Who the last request was signed in as, and why it wasn't the app. */
  signedInAs = "";
  private token?: string;

  constructor(
    private readonly repository: string,
    private readonly env: GitHubSignIn,
    private readonly fetchImpl: Fetch,
  ) {}

  private async signIn() {
    let why = "the app's key is not set";
    if (this.env.GITHUB_APP_PRIVATE_KEY) {
      try {
        const token = await appToken(this.env, this.fetchImpl);
        this.signedInAs = "the app";
        return token;
      } catch (error) {
        why = `the app couldn't sign in: ${error instanceof Error ? error.message : String(error)}`;
      }
    }
    if (!this.env.GITHUB_TOKEN) throw new Error(`Can't sign in to GitHub: ${why}, and GITHUB_TOKEN is not set`);
    return this.fallBack(why);
  }

  private fallBack(why: string) {
    if (this.env.GITHUB_APP_PRIVATE_KEY) console.log(JSON.stringify({ event: "github-app-not-used", why }));
    this.signedInAs = `the shared token, because ${why}`;
    return this.env.GITHUB_TOKEN!;
  }

  async request<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
    this.token ??= await this.signIn();
    let response = await this.send(method, path, body);
    // GitHub did nothing with a request it refused, so sending it again can't open a second issue.
    if (this.signedInAs === "the app" && this.env.GITHUB_TOKEN && [401, 403, 404, 429].includes(response.status)) {
      this.token = this.fallBack(`GitHub answered the app's ${method} ${path} with ${response.status}${limits(response.headers)}`);
      response = await this.send(method, path, body);
    }
    if (!response.ok) {
      throw new Error(`GitHub ${method} ${path} returned ${response.status}${limits(response.headers)}, signed in as ${this.signedInAs}`);
    }
    return response.status === 204 ? null : ((await response.json()) as T);
  }

  private send(method: string, path: string, body: unknown) {
    // Called on its own, not as this.fetchImpl(...): Workers' fetch throws "Illegal invocation" as a method.
    const { fetchImpl } = this;
    return fetchImpl(`https://api.github.com/repos/${this.repository}${path}`, {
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
  }
}
