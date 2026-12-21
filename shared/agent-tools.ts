import { z } from 'zod';
import type { CoachStore } from './db-interface.ts';
import {
  computeProgress,
  ensureDailyPlan,
  ensureWeeklyPlan,
  markProblemHard,
  setWeekTopicAndReplan,
  skipTodayProblems,
  swapAssignedProblem,
} from './planner.ts';
import { resolveTopicSlug } from './seed.ts';
import { getIstDateKey } from './timezone.ts';
import type { SyncResult, ToolName } from './types.ts';

export interface ToolDefinition {
  name: ToolName;
  description: string;
  jsonSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
  zodSchema: z.ZodTypeAny;
  mutates: boolean;
}

export const TOOL_DEFINITIONS: ToolDefinition[] = [
  {
    name: 'get_today',
    description: "Get today's assigned LeetCode problems (IST), their statuses, difficulty, pattern, and source (new, carry_over, or revision).",
    jsonSchema: {
      type: 'object',
      properties: {},
    },
    zodSchema: z.object({}),
    mutates: false,
  },
  {
    name: 'get_week_plan',
    description: "Get this week's active study topic, week start date (Monday IST), and weekly assignments.",
    jsonSchema: {
      type: 'object',
      properties: {},
    },
    zodSchema: z.object({}),
    mutates: false,
  },
  {
    name: 'set_week_topic',
    description: "Change this week's focus topic and replan today's pending new problems accordingly. Preserves already-solved problems and active revisions.",
    jsonSchema: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'Topic name or slug, e.g. "sliding window", "graphs", "dynamic-programming", "strings".',
        },
      },
      required: ['topic'],
    },
    zodSchema: z.object({
      topic: z.string().min(1).max(80),
    }),
    mutates: true,
  },
  {
    name: 'swap_problem',
    description: "Replace one pending problem assigned today with another unsolved free problem from this week's topic.",
    jsonSchema: {
      type: 'object',
      properties: {
        problem: {
          type: 'string',
          description: 'Assignment ID or LeetCode problem slug to replace.',
        },
      },
      required: ['problem'],
    },
    zodSchema: z.object({
      problem: z.string().min(1).max(160),
    }),
    mutates: true,
  },
  {
    name: 'skip_today',
    description: "Skip today's pending problems (or one specific problem slug/id).",
    jsonSchema: {
      type: 'object',
      properties: {
        problem: {
          type: 'string',
          description: 'Optional problem slug or assignment ID to skip. Omit to skip all pending problems today.',
        },
      },
    },
    zodSchema: z.object({
      problem: z.string().max(160).optional(),
    }),
    mutates: true,
  },
  {
    name: 'mark_hard',
    description: 'Mark a problem as too hard so it enters the spaced revision queue (3, 7, 21 days).',
    jsonSchema: {
      type: 'object',
      properties: {
        problem: {
          type: 'string',
          description: 'Problem slug or assignment ID.',
        },
      },
      required: ['problem'],
    },
    zodSchema: z.object({
      problem: z.string().min(1).max(160),
    }),
    mutates: true,
  },
  {
    name: 'get_progress',
    description: 'Get overall statistics: solved counts by topic and difficulty, daily streak, weak areas, and upcoming revisions.',
    jsonSchema: {
      type: 'object',
      properties: {},
    },
    zodSchema: z.object({}),
    mutates: false,
  },
  {
    name: 'sync_now',
    description: 'Trigger a read-only refresh from LeetCode GraphQL to mark newly solved problems and record failed attempts.',
    jsonSchema: {
      type: 'object',
      properties: {},
    },
    zodSchema: z.object({}),
    mutates: true,
  },
];

export const GEMINI_FUNCTION_TOOLS = TOOL_DEFINITIONS.map((tool) => ({
  type: 'function' as const,
  name: tool.name,
  description: tool.description,
  parameters: tool.jsonSchema,
}));

export interface ToolExecutionContext {
  store: CoachStore;
  runSync: () => Promise<SyncResult>;
}

export interface ToolExecutionOutput {
  ok: boolean;
  data: unknown;
  summary: string;
  changedEntity?: string;
}

export async function executeCoachTool(
  name: string,
  rawArgs: unknown,
  ctx: ToolExecutionContext
): Promise<ToolExecutionOutput> {
  const def = TOOL_DEFINITIONS.find((t) => t.name === name);
  if (!def) {
    return {
      ok: false,
      data: { error: `Unknown tool: ${name}` },
      summary: `Unknown tool "${name}"`,
    };
  }

  const parsed = def.zodSchema.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return {
      ok: false,
      data: { error: 'Invalid arguments', issues: parsed.error.issues },
      summary: `Invalid arguments for ${name}`,
    };
  }

  const todayKey = getIstDateKey();

  try {
    switch (def.name) {
      case 'get_today': {
        const items = await ensureDailyPlan(ctx.store, todayKey);
        const weekPlan = await ensureWeeklyPlan(ctx.store, todayKey);
        const compact = items.map((a) => ({
          id: a.id,
          slug: a.slug,
          frontendId: a.problem?.frontendId ?? null,
          title: a.problem?.title ?? a.slug,
          difficulty: a.problem?.difficulty ?? 'Medium',
          pattern: a.problem?.curatedPattern ?? weekPlan.topicName ?? '',
          source: a.source,
          status: a.status,
          carryOverFrom: a.carryOverFrom,
          revisionStage: a.revisionStage,
          url: `https://leetcode.com/problems/${a.slug}/`,
        }));
        return {
          ok: true,
          data: { dateIst: todayKey, weekTopic: weekPlan.topicName, problems: compact },
          summary: `Loaded ${compact.length} problems for today (${weekPlan.topicName})`,
        };
      }

      case 'get_week_plan': {
        const progress = await computeProgress(ctx.store, todayKey);
        const settings = await ctx.store.getSettings();
        return {
          ok: true,
          data: {
            weekStart: progress.weekPlan.weekStart,
            topicSlug: progress.weekPlan.topicSlug,
            topicName: progress.weekPlan.topicName,
            stats: progress.weekStats,
            topicOrder: settings.topicOrder,
            assignments: progress.weekAssignments.map((a) => ({
              dateKey: a.dateKey,
              slug: a.slug,
              title: a.problem?.title ?? a.slug,
              difficulty: a.problem?.difficulty ?? 'Medium',
              status: a.status,
              source: a.source,
            })),
          },
          summary: `Current week topic: ${progress.weekPlan.topicName} (${progress.weekStats.solved}/${progress.weekStats.assigned} solved)`,
        };
      }

      case 'set_week_topic': {
        const { topic } = parsed.data as { topic: string };
        const slug = resolveTopicSlug(topic);
        if (!slug) {
          const valid = (await ctx.store.listTopics()).map((t) => t.name).join(', ');
          return {
            ok: false,
            data: { error: `Unknown topic "${topic}". Valid topics: ${valid}` },
            summary: `Could not match topic "${topic}"`,
          };
        }
        const res = await setWeekTopicAndReplan(ctx.store, slug, todayKey);
        return {
          ok: true,
          data: {
            weekStart: res.plan.weekStart,
            topicSlug: res.plan.topicSlug,
            topicName: res.plan.topicName,
            replacedCount: res.replacedCount,
            today: res.today.map((a) => ({
              slug: a.slug,
              title: a.problem?.title ?? a.slug,
              difficulty: a.problem?.difficulty ?? 'Medium',
              status: a.status,
              source: a.source,
            })),
          },
          summary: `Switched week topic to ${res.plan.topicName} and replanned today`,
          changedEntity: `Week plan changed to ${res.plan.topicName} (${res.replacedCount} pending slot(s) replanned)`,
        };
      }

      case 'swap_problem': {
        const { problem } = parsed.data as { problem: string };
        const res = await swapAssignedProblem(ctx.store, problem, todayKey);
        return {
          ok: true,
          data: {
            removedSlug: res.removed.slug,
            added: res.added
              ? {
                  slug: res.added.slug,
                  title: res.added.problem?.title ?? res.added.slug,
                  difficulty: res.added.problem?.difficulty ?? 'Medium',
                }
              : null,
          },
          summary: res.added
            ? `Swapped ${res.removed.slug} for ${res.added.problem?.title ?? res.added.slug}`
            : `Skipped ${res.removed.slug}; no more unsolved free problems in this topic`,
          changedEntity: res.added
            ? `Swapped "${res.removed.slug}" → "${res.added.problem?.title ?? res.added.slug}"`
            : `Skipped "${res.removed.slug}" (topic exhausted)`,
        };
      }

      case 'skip_today': {
        const { problem } = parsed.data as { problem?: string };
        const res = await skipTodayProblems(ctx.store, todayKey, problem);
        return {
          ok: true,
          data: {
            skippedCount: res.skippedCount,
            remainingPending: res.today.filter((a) => a.status === 'pending').length,
          },
          summary:
            res.skippedCount > 0
              ? `Skipped ${res.skippedCount} problem(s) for today`
              : problem
                ? `No pending assignment matching "${problem}" to skip`
                : 'No pending problems to skip today',
          changedEntity:
            res.skippedCount > 0
              ? `Skipped ${res.skippedCount} pending problem(s) for ${todayKey}`
              : undefined,
        };
      }

      case 'mark_hard': {
        const { problem } = parsed.data as { problem: string };
        const res = await markProblemHard(ctx.store, problem, todayKey);
        return {
          ok: true,
          data: {
            slug: res.slug,
            revisionId: res.revision.id,
            dueDate: res.revision.dueDate,
            stage: res.revision.stage,
          },
          summary: `Scheduled revision for ${res.slug} on ${res.revision.dueDate}`,
          changedEntity: `Added "${res.slug}" to revision queue (due ${res.revision.dueDate})`,
        };
      }

      case 'get_progress': {
        const progress = await computeProgress(ctx.store, todayKey);
        return {
          ok: true,
          data: {
            weekTopic: progress.weekPlan.topicName,
            weekStats: progress.weekStats,
            totals: progress.totals,
            streakDays: progress.streakDays,
            longestStreakDays: progress.longestStreakDays,
            weakAreas: progress.weakAreas,
            revisionsDueCount: progress.revisionsDue.length,
            topTopics: progress.topics.map((t) => ({
              topic: t.name,
              solved: t.solvedCount,
              totalCurated: t.totalCurated,
              pendingRevisions: t.pendingRevisionCount,
            })),
          },
          summary: `${progress.totals.solved} solved total · ${progress.streakDays}-day streak`,
        };
      }

      case 'sync_now': {
        const sync = await ctx.runSync();
        return {
          ok: sync.ok,
          data: sync,
          summary: sync.message,
          changedEntity: sync.ok
            ? sync.newlyMarkedSolved.length > 0
              ? `Synced LeetCode: marked ${sync.newlyMarkedSolved.length} solved`
              : sync.failedAttemptSlugs.length > 0
                ? `Synced LeetCode: recorded ${sync.failedAttemptSlugs.length} attempted problem(s)`
                : undefined
            : undefined,
        };
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      data: { error: message },
      summary: `Tool ${name} failed: ${message}`,
    };
  }
}
