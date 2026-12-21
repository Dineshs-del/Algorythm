import { TOOL_DEFINITIONS, executeCoachTool } from '../shared/agent-tools.ts';
import { ensureDailyPlan, ensureWeeklyPlan, finalizeWeekAndPlanNext } from '../shared/planner.ts';
import { buildReminderDedupeKey, getIstDateKey, isWithinReminderWindow } from '../shared/timezone.ts';
import { D1CoachStore, type D1Database } from './d1-store.ts';

export interface Env {
  DB: D1Database;
  ASSETS: { fetch(req: Request): Promise<Response> };
  LEETCODE_SESSION?: string;
  LEETCODE_CSRF_TOKEN?: string;
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  APP_PASSPHRASE?: string;
  MCP_TOKEN?: string;
  VAPID_PUBLIC_KEY?: string;
  VAPID_PRIVATE_KEY?: string;
  VAPID_SUBJECT?: string;
}

/**
 * Step 1 connectivity probe: tests whether Cloudflare Worker egress
 * can authenticate with LeetCode GraphQL using LEETCODE_SESSION.
 */
async function probeLeetCode(env: Env) {
  if (!env.LEETCODE_SESSION) {
    return { ok: false, reason: 'LEETCODE_SESSION secret is missing' };
  }
  const cookie = env.LEETCODE_CSRF_TOKEN
    ? `LEETCODE_SESSION=${env.LEETCODE_SESSION}; csrftoken=${env.LEETCODE_CSRF_TOKEN}`
    : `LEETCODE_SESSION=${env.LEETCODE_SESSION}`;
  const res = await fetch('https://leetcode.com/graphql', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Referer: 'https://leetcode.com',
      Cookie: cookie,
      ...(env.LEETCODE_CSRF_TOKEN ? { 'x-csrftoken': env.LEETCODE_CSRF_TOKEN } : {}),
    },
    body: JSON.stringify({
      query: 'query globalData { userStatus { isSignedIn username } }',
    }),
  });
  const ct = res.headers.get('content-type') ?? '';
  if (!res.ok || !ct.includes('application/json')) {
    return { ok: false, status: res.status, blocked: true, contentType: ct };
  }
  const data = (await res.json()) as { data?: { userStatus?: { isSignedIn: boolean; username: string } } };
  return {
    ok: Boolean(data.data?.userStatus?.isSignedIn),
    username: data.data?.userStatus?.username ?? null,
  };
}

function constantTimeEquals(a: string, b: string): boolean {
  if (a.length !== b.length || a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const store = new D1CoachStore(env.DB);
    await store.ensureSeeded();

    // Protected connectivity probe (Section 12 Step 1)
    if (url.pathname === '/api/probe-leetcode') {
      const auth = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
      if (!env.MCP_TOKEN || !constantTimeEquals(auth, env.MCP_TOKEN)) {
        return Response.json({ error: 'Unauthorized' }, { status: 401 });
      }
      return Response.json(await probeLeetCode(env));
    }

    // Remote MCP Streamable HTTP endpoint protected with MCP_TOKEN
    if (url.pathname === '/mcp') {
      const auth = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
      if (!env.MCP_TOKEN || !constantTimeEquals(auth, env.MCP_TOKEN)) {
        return Response.json({ error: 'Invalid or missing MCP token' }, { status: 401 });
      }
      if (request.method !== 'POST') {
        return Response.json({ error: 'Use POST for stateless MCP requests' }, { status: 405 });
      }
      const msg = (await request.json()) as {
        jsonrpc: '2.0';
        id?: string | number | null;
        method: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === 'initialize') {
        return Response.json({
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            protocolVersion: '2025-03-26',
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: 'leetcode-coach-mcp', version: '1.0.0' },
          },
        });
      }
      if (msg.method === 'tools/list') {
        return Response.json({
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            tools: TOOL_DEFINITIONS.map((t) => ({
              name: t.name,
              description: t.description,
              inputSchema: t.jsonSchema,
            })),
          },
        });
      }
      if (msg.method === 'tools/call') {
        const out = await executeCoachTool(String(msg.params?.name ?? ''), msg.params?.arguments ?? {}, {
          store,
          runSync: async () => ({
            ok: false,
            status: 'not_configured',
            mode: 'manual',
            fetchedCount: 0,
            solvedCount: 0,
            newlyMarkedSolved: [],
            failedAttemptSlugs: [],
            hasMore: false,
            cursorSkip: 0,
            message: 'Run Node sync script or connect full Worker sync handler.',
          }),
        });
        return Response.json({
          jsonrpc: '2.0',
          id: msg.id ?? null,
          result: {
            content: [{ type: 'text', text: JSON.stringify(out.data, null, 2) }],
            isError: !out.ok,
          },
        });
      }
      return Response.json({
        jsonrpc: '2.0',
        id: msg.id ?? null,
        error: { code: -32601, message: `Method not found: ${msg.method}` },
      });
    }

    // Serve built PWA frontend assets
    return env.ASSETS.fetch(request);
  },

  async scheduled(_event: unknown, env: Env): Promise<void> {
    const store = new D1CoachStore(env.DB);
    await store.ensureSeeded();
    const now = new Date();
    const todayKey = getIstDateKey(now);
    const settings = await store.getSettings();
    await ensureWeeklyPlan(store, todayKey);
    await ensureDailyPlan(store, todayKey, now.toISOString());

    if (isWithinReminderWindow(now, settings.sundaySummaryTime, 30, 0)) {
      const key = buildReminderDedupeKey('sunday_summary', todayKey);
      if (!(await store.hasNotificationBeenSent(key))) {
        await finalizeWeekAndPlanNext(store, todayKey);
        await store.recordNotificationSent(key, 'sunday_summary', 0);
      }
    }
  },
};
