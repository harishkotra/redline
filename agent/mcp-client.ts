import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export const MCP_URL = 'http://127.0.0.1:4011/mcp';
export const MCP_CONTROL = 'http://127.0.0.1:4011';

/** A thin typed wrapper over the MCP client that surfaces tool rejections as errors. */
export class McpTools {
  private constructor(private client: Client) {}

  static async connect(): Promise<McpTools> {
    const client = new Client({ name: 'redline-agent', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(new URL(MCP_URL)));
    return new McpTools(client);
  }

  private async call(name: string, args: Record<string, unknown>): Promise<any> {
    const res: any = await this.client.callTool({ name, arguments: args });
    const text = (res.content ?? [])
      .filter((c: any) => c.type === 'text')
      .map((c: any) => c.text)
      .join('\n');
    if (res.isError) throw new Error(text || `${name} failed`);
    try {
      return JSON.parse(text);
    } catch {
      return { text };
    }
  }

  httpProbe(args: {
    method: string;
    path: string;
    headers?: Record<string, string>;
    body?: string;
    url?: string;
  }) {
    return this.call('http_probe', args);
  }

  readSource(path: string) {
    return this.call('read_source', { path });
  }

  listRoutes() {
    return this.call('list_routes', {});
  }

  recordFinding(args: {
    title: string;
    route: string;
    severity: string;
    transcriptId: string;
    why: string;
    repro: string;
    marker?: string;
  }) {
    return this.call('record_finding', args);
  }

  recordProtected(args: { route: string; reason: string; transcriptId: string }) {
    return this.call('record_protected', args);
  }

  finish(summary: string) {
    return this.call('finish', { summary });
  }

  async close() {
    await this.client.close();
  }
}

export async function resetEngagementRun(maxRequests = 120): Promise<{ runId: string; dir: string; maxRequests: number }> {
  const res = await fetch(`${MCP_CONTROL}/control/reset`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ maxRequests }),
  });
  if (!res.ok) throw new Error(`reset failed: ${res.status}`);
  return (await res.json()) as { runId: string; dir: string; maxRequests: number };
}

export async function mcpState(): Promise<any> {
  const res = await fetch(`${MCP_CONTROL}/control/state`);
  if (!res.ok) throw new Error(`state failed: ${res.status}`);
  return res.json();
}
