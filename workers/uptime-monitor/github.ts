type Fetch = typeof fetch;

/** Which of GitHub's limits refused a request, if one did. */
function limits(headers: Headers) {
  const wait = headers.get("retry-after");
  if (wait) return `, asking to wait ${wait} s`;
  if (headers.get("x-ratelimit-remaining") !== "0") return "";
  return `, with none of its ${headers.get("x-ratelimit-limit")} requests left until ${new Date(Number(headers.get("x-ratelimit-reset")) * 1000).toISOString()}`;
}

export class GitHub {
  constructor(
    private readonly repository: string,
    private readonly token: string,
    private readonly fetchImpl: Fetch,
  ) {}

  async request<T = Record<string, unknown>>(method: string, path: string, body?: unknown) {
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
      throw new Error(`GitHub ${method} ${path} returned ${response.status}${limits(response.headers)}`);
    }
    return response.status === 204 ? null : ((await response.json()) as T);
  }
}
