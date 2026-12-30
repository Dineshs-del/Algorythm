import type { CoachStore } from './db-interface.ts';
import type {
  AgentRole,
  ChatChannel,
  ChatRoutingInfo,
  ChatRoutingState,
  DailyAssignment,
  Problem,
  TutorThread,
} from './types.ts';

export interface ProblemCandidate {
  slug: string;
  frontendId: number | null;
  title: string;
  difficulty?: Problem['difficulty'] | null;
}

export type ProblemResolution =
  | { kind: 'resolved'; problem: ProblemCandidate }
  | { kind: 'ambiguous'; matches: ProblemCandidate[] }
  | { kind: 'not_found' };

export type ParsedTagCommand =
  | { kind: 'none'; message: string }
  | { kind: 'main'; message: string }
  | { kind: 'tutor'; query: string; message: string };

function normalizeText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .replace(/-/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatProblemLabel(
  problem: { title?: string | null; slug: string; frontendId?: number | null }
): string {
  const title = problem.title?.trim() || problem.slug;
  return problem.frontendId != null ? `#${problem.frontendId} ${title}` : title;
}

export function formatTelegramTutorPrefix(
  problem: { title?: string | null; slug: string; frontendId?: number | null }
): string {
  return formatProblemLabel(problem);
}

/**
 * Pure code parser for @tutor / /tutor and @main / /main switching tags.
 * Zero model calls.
 */
export function parseChatTagCommand(rawText: string): ParsedTagCommand {
  const trimmed = rawText.trim();
  if (!trimmed) return { kind: 'none', message: '' };

  const mainMatch = /^([@/])main(?:@[a-z0-9_]+)?(?:\s*[:—–-]\s*|\s+)?([\s\S]*)$/i.exec(trimmed);
  if (mainMatch) {
    return { kind: 'main', message: (mainMatch[2] ?? '').trim() };
  }

  const tutorMatch = /^([@/])tutor(?:@[a-z0-9_]+)?(?:\s+([\s\S]*))?$/i.exec(trimmed);
  if (!tutorMatch) {
    return { kind: 'none', message: trimmed };
  }

  const rest = (tutorMatch[2] ?? '').trim();
  if (!rest) {
    return { kind: 'tutor', query: '', message: '' };
  }

  // Explicit separator splits problem query from the first question: "@tutor two sum: why hashmap?"
  const sepMatch = /^([^:\n—–]+?)\s*[:\n—–]\s*([\s\S]+)$/.exec(rest);
  if (sepMatch) {
    return {
      kind: 'tutor',
      query: sepMatch[1].trim(),
      message: sepMatch[2].trim(),
    };
  }

  // Numeric problem reference optionally followed by a question: "@tutor 1 how do I start?"
  const numMatch = /^#?(\d+)(?:\s+([\s\S]+))?$/.exec(rest);
  if (numMatch) {
    const trailing = (numMatch[2] ?? '').trim();
    return {
      kind: 'tutor',
      query: numMatch[1],
      message: trailing,
    };
  }

  return { kind: 'tutor', query: rest, message: '' };
}

/**
 * Deterministically resolves a user-typed problem query ("two sum", "1", "#1", "two-sum")
 * against known candidates. Never guesses when ambiguous.
 */
export function resolveProblemReference(
  rawQuery: string,
  candidates: ProblemCandidate[]
): ProblemResolution {
  const query = rawQuery.trim();
  if (!query) return { kind: 'not_found' };

  const numOnly = /^#?(\d+)$/.exec(query);
  if (numOnly) {
    const id = Number(numOnly[1]);
    const exactId = candidates.filter((c) => c.frontendId === id);
    if (exactId.length === 1) return { kind: 'resolved', problem: exactId[0] };
    if (exactId.length > 1) return { kind: 'ambiguous', matches: exactId.slice(0, 5) };
    return { kind: 'not_found' };
  }

  const qLower = query.toLowerCase();
  const qNorm = normalizeText(query);
  if (!qNorm) return { kind: 'not_found' };

  const seen = new Set<string>();
  const unique = candidates.filter((c) => {
    if (seen.has(c.slug)) return false;
    seen.add(c.slug);
    return true;
  });

  // 1. Exact slug match
  const exactSlug = unique.find((c) => c.slug.toLowerCase() === qLower);
  if (exactSlug) return { kind: 'resolved', problem: exactSlug };

  // 2. Exact normalized title or slug match
  const exactTitle = unique.filter(
    (c) => normalizeText(c.title) === qNorm || normalizeText(c.slug) === qNorm
  );
  if (exactTitle.length === 1) return { kind: 'resolved', problem: exactTitle[0] };
  if (exactTitle.length > 1) return { kind: 'ambiguous', matches: exactTitle.slice(0, 5) };

  // 3. Substring match on normalized title / slug (requires >= 2 chars)
  if (qNorm.length >= 2) {
    const subMatches = unique.filter((c) => {
      const nt = normalizeText(c.title);
      const ns = normalizeText(c.slug);
      return nt.includes(qNorm) || ns.includes(qNorm);
    });
    if (subMatches.length === 1) return { kind: 'resolved', problem: subMatches[0] };
    if (subMatches.length > 1) {
      // Prefer prefix match ONLY if uniquely narrow
      const prefix = subMatches.filter((c) => normalizeText(c.title).startsWith(qNorm));
      if (prefix.length === 1) return { kind: 'resolved', problem: prefix[0] };
      return { kind: 'ambiguous', matches: subMatches.slice(0, 5) };
    }
  }

  // 4. All query tokens present in title or slug
  const qTokens = qNorm.split(' ').filter((t) => t.length >= 2);
  if (qTokens.length >= 2) {
    const tokenMatches = unique.filter((c) => {
      const hay = `${normalizeText(c.title)} ${normalizeText(c.slug)}`;
      return qTokens.every((t) => hay.includes(t));
    });
    if (tokenMatches.length === 1) return { kind: 'resolved', problem: tokenMatches[0] };
    if (tokenMatches.length > 1) return { kind: 'ambiguous', matches: tokenMatches.slice(0, 5) };
  }

  return { kind: 'not_found' };
}

const PLAN_OR_ORCHESTRATION_RE =
  /\b(plan|today|week|topic|swap|skip|daily target|target|progress|streak|sync|setting|settings|reminder|notification|summary|check[- ]?in|how am i doing|backlog|skip day)\b/i;

const TUTOR_HELP_INTENT_RE =
  /\b(hint|clue|stuck on|help with|help me with|explain|walkthrough|walk me through|approach for|how to solve|debug my|why is my|solution for|teach me)\b/i;

/**
 * Code-only detection of when a main-chat user message is clearly asking for teaching
 * help on a specific problem. Zero model calls.
 */
export function detectMainToTutorHandoff(
  rawText: string,
  candidates: ProblemCandidate[],
  todayItems: DailyAssignment[]
): { kind: 'none' } | { kind: 'resolved'; problem: ProblemCandidate } | { kind: 'ambiguous'; matches: ProblemCandidate[] } {
  const trimmed = rawText.trim();
  if (!trimmed || !TUTOR_HELP_INTENT_RE.test(trimmed)) return { kind: 'none' };
  if (PLAN_OR_ORCHESTRATION_RE.test(trimmed) && !/\b(stuck on|help with|hint for|explain|walkthrough|approach for|how to solve|solution for)\b/i.test(trimmed)) {
    return { kind: 'none' };
  }

  // Extract explicit numeric problem reference like "#1" or "problem 242"
  const numRef = /(?:#|\bproblem\s+#?)(\d{1,5})\b/i.exec(trimmed);
  if (numRef) {
    const res = resolveProblemReference(numRef[1], candidates);
    if (res.kind === 'resolved') return { kind: 'resolved', problem: res.problem };
    if (res.kind === 'ambiguous') return { kind: 'ambiguous', matches: res.matches };
  }

  // Try matching longest candidate titles/slugs mentioned inside the message
  const normMsg = ` ${normalizeText(trimmed)} `;
  const matching: Array<{ cand: ProblemCandidate; len: number }> = [];
  const seen = new Set<string>();
  for (const cand of candidates) {
    if (seen.has(cand.slug)) continue;
    seen.add(cand.slug);
    const normTitle = normalizeText(cand.title);
    if (normTitle.length >= 4 && normMsg.includes(` ${normTitle} `)) {
      matching.push({ cand, len: normTitle.length });
    }
  }
  if (matching.length > 0) {
    matching.sort((a, b) => b.len - a.len);
    const bestLen = matching[0].len;
    const tied = matching.filter((m) => m.len === bestLen).map((m) => m.cand);
    if (tied.length === 1) return { kind: 'resolved', problem: tied[0] };
    return { kind: 'ambiguous', matches: tied.slice(0, 5) };
  }

  // Fallback for "give me a hint" / "I'm stuck" without naming a problem ONLY if today has exactly 1 pending problem
  if (/^\s*(give me a hint|need a hint|hint please|i'?m stuck|stuck)\W*$/i.test(trimmed)) {
    const pending = todayItems.filter((a) => a.status === 'pending');
    if (pending.length === 1) {
      const p = pending[0];
      return {
        kind: 'resolved',
        problem: {
          slug: p.slug,
          frontendId: p.problem?.frontendId ?? null,
          title: p.problem?.title ?? p.slug,
          difficulty: p.problem?.difficulty ?? null,
        },
      };
    }
  }

  return { kind: 'none' };
}

export async function loadProblemCandidates(
  store: CoachStore,
  todayKey: string
): Promise<{ candidates: ProblemCandidate[]; todayItems: DailyAssignment[] }> {
  const [todayAssignments, problems, threads] = await Promise.all([
    store.listAssignmentsByDate(todayKey),
    store.listProblems(),
    store.listTutorThreads(50),
  ]);
  const probMap = new Map<string, Problem>(problems.map((p) => [p.slug, p]));
  const todayItems: DailyAssignment[] = todayAssignments.map((a) => ({
    ...a,
    problem: probMap.get(a.slug),
  }));

  const seen = new Set<string>();
  const candidates: ProblemCandidate[] = [];
  const push = (c: ProblemCandidate) => {
    if (seen.has(c.slug)) return;
    seen.add(c.slug);
    candidates.push(c);
  };

  for (const a of todayItems) {
    push({
      slug: a.slug,
      frontendId: a.problem?.frontendId ?? null,
      title: a.problem?.title ?? a.slug,
      difficulty: a.problem?.difficulty ?? null,
    });
  }
  for (const t of threads) {
    const p = probMap.get(t.problemSlug);
    push({
      slug: t.problemSlug,
      frontendId: p?.frontendId ?? t.frontendId ?? null,
      title: p?.title ?? t.problemTitle ?? t.problemSlug,
      difficulty: p?.difficulty ?? t.difficulty ?? null,
    });
  }
  for (const p of problems) {
    push({
      slug: p.slug,
      frontendId: p.frontendId,
      title: p.title,
      difficulty: p.difficulty,
    });
  }

  return { candidates, todayItems };
}

/**
 * Syncs revision folding state for a problem's tutor thread:
 * - When a problem returns for an active unsolved revision (new revisionId), folds previous
 *   messages (increments activeCycle, sets revisionFolded = true, resets hintsUsed = 0).
 * - When that revision is solved/completed again, clears revisionFolded = false so old chat
 *   history can be reopened.
 */
export async function syncRevisionFoldingForThread(
  store: CoachStore,
  thread: TutorThread,
  todayKey: string,
  prefetchedRevisions?: Awaited<ReturnType<CoachStore['listRevisions']>>,
  prefetchedToday?: DailyAssignment[]
): Promise<TutorThread> {
  const revisions = (prefetchedRevisions ?? (await store.listRevisions())).filter(
    (r) => r.slug === thread.problemSlug
  );
  const todayItems = prefetchedToday ?? (await store.listAssignmentsByDate(todayKey));
  const todayPendingRev = todayItems.find(
    (a) => a.slug === thread.problemSlug && a.source === 'revision' && a.status === 'pending'
  );

  // Pick the newest active revision if assigned/pending and due (or on today's list)
  const activeRevs = revisions
    .filter((r) => r.status === 'assigned' || (r.status === 'pending' && r.dueDate <= todayKey))
    .sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt));

  const activeRevId = todayPendingRev?.revisionId ?? activeRevs[0]?.id ?? null;

  let updated = thread;
  let dirty = false;

  if (activeRevId) {
    if (thread.lastRevisionId !== activeRevId) {
      // Only fold into a fresh cycle if the thread already has messages or existed prior
      const existingCount =
        thread.messageCount && thread.messageCount > 0
          ? thread.messageCount
          : (await store.listTutorMessages(thread.id, { cycle: thread.activeCycle, limit: 1 })).length;
      const shouldFold = existingCount > 0 || thread.lastRevisionId !== null;
      const nextCycle = shouldFold ? thread.activeCycle + 1 : thread.activeCycle;
      updated = {
        ...thread,
        activeCycle: nextCycle,
        revisionFolded: shouldFold,
        lastRevisionId: activeRevId,
        hintsUsed: 0,
        hintStep: 0,
        triedAsked: false,
        updatedAt: new Date().toISOString(),
      };
      dirty = true;
    } else if (!thread.revisionFolded && thread.activeCycle > 1) {
      updated = {
        ...thread,
        revisionFolded: true,
        updatedAt: new Date().toISOString(),
      };
      dirty = true;
    }
  } else if (thread.revisionFolded) {
    // Active revision was completed (solved again) or cancelled — unfold previous chat!
    updated = {
      ...thread,
      revisionFolded: false,
      updatedAt: new Date().toISOString(),
    };
    dirty = true;
  }

  if (dirty) {
    await store.upsertTutorThread(updated);
  }
  return updated;
}

export async function ensureTutorThreadForProblem(
  store: CoachStore,
  slug: string,
  todayKey: string
): Promise<TutorThread> {
  const [existing, problem] = await Promise.all([
    store.getTutorThread(slug),
    store.getProblem(slug),
  ]);
  const title = problem?.title ?? existing?.problemTitle ?? slug;
  const now = new Date().toISOString();

  let thread: TutorThread;
  if (existing) {
    thread = existing;
    if (problem?.title && existing.problemTitle !== problem.title) {
      thread = { ...existing, problemTitle: problem.title, updatedAt: now };
      await store.upsertTutorThread(thread);
    }
  } else {
    thread = {
      id: `thread_${slug}`,
      problemSlug: slug,
      problemTitle: title,
      hintsUsed: 0,
      hintStep: 0,
      triedAsked: false,
      lessonOffered: false,
      stuckSummary: null,
      activeCycle: 1,
      revisionFolded: false,
      lastRevisionId: null,
      lastMessageAt: now,
      createdAt: now,
      updatedAt: now,
      frontendId: problem?.frontendId ?? null,
      difficulty: problem?.difficulty ?? null,
      messageCount: 0,
      hasFoldedHistory: false,
    };
    await store.upsertTutorThread(thread);
  }

  return syncRevisionFoldingForThread(store, thread, todayKey);
}

/**
 * Formats compact tutor thread summaries ONLY (problem, hints used, stuck summary).
 * NEVER includes full tutor transcripts.
 */
export function formatTutorSummariesForMainPrompt(threads: TutorThread[]): string {
  if (threads.length === 0) return '';
  const lines = threads.slice(0, 12).map((t) => {
    const label = formatProblemLabel({
      title: t.problemTitle,
      slug: t.problemSlug,
      frontendId: t.frontendId ?? null,
    });
    const parts: string[] = [
      t.hintStep > 0
        ? `hint step ${t.hintStep}/5 (${t.hintsUsed} hint(s) used)`
        : `${t.hintsUsed} hint(s) used`,
    ];
    if (t.stuckSummary) parts.push(`stuck on: ${t.stuckSummary}`);
    if (t.revisionFolded) parts.push('revision in progress (fresh chat)');
    return `- ${label} (${t.problemSlug}): ${parts.join(' · ')}`;
  });
  return `Tutor question-chat summaries (summaries only, never full transcripts):\n${lines.join('\n')}`;
}

export type RouteDecision =
  | {
      kind: 'direct_reply';
      text: string;
      routing: ChatRoutingInfo;
      thread?: TutorThread | null;
    }
  | {
      kind: 'run_agent';
      role: AgentRole;
      message: string;
      problemSlug: string | null;
      thread?: TutorThread | null;
      routing: ChatRoutingInfo;
    };

function formatAmbiguousReply(matches: ProblemCandidate[]): string {
  const list = matches.map((m) => formatProblemLabel(m)).join(', ');
  return `Which problem did you mean? Matches: ${list}. Reply with \`@tutor <number>\` or the exact name.`;
}

function buildRoutingState(
  channel: ChatChannel,
  activeAgent: AgentRole,
  activeProblemSlug: string | null,
  lastProblemSlug: string | null
): ChatRoutingState {
  return {
    channel,
    activeAgent,
    activeProblemSlug,
    lastProblemSlug,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Routes an incoming chat message purely in code (zero extra model calls).
 * Handles @tutor, /tutor, @main, /main, explicit UI thread selection, sticky tutor mode,
 * and unambiguous main-to-tutor handoff when asking for help with a problem.
 */
export async function routeIncomingChatMessage(
  store: CoachStore,
  channel: ChatChannel,
  rawText: string,
  todayKey: string,
  explicitTarget?: { agentRole?: AgentRole; problemSlug?: string | null }
): Promise<RouteDecision> {
  const parsed = parseChatTagCommand(rawText);
  const existingState = await store.getChatRoutingState(channel);
  const lastSlug = existingState?.lastProblemSlug ?? null;

  // 1. Explicit @main / /main
  if (parsed.kind === 'main') {
    const nextState = buildRoutingState(channel, 'main', null, lastSlug);
    await store.upsertChatRoutingState(nextState);
    const routing: ChatRoutingInfo = {
      activeAgent: 'main',
      activeProblemSlug: null,
      activeProblemTitle: null,
      lastProblemSlug: lastSlug,
      switched: true,
    };
    if (!parsed.message) {
      return {
        kind: 'direct_reply',
        text: 'Back with Algorythm (main chat). Ask about your plan, progress, or topic anytime.',
        routing,
      };
    }
    return {
      kind: 'run_agent',
      role: 'main',
      message: parsed.message,
      problemSlug: null,
      routing,
    };
  }

  // 2. Explicit @tutor / /tutor
  if (parsed.kind === 'tutor') {
    const { candidates, todayItems } = await loadProblemCandidates(store, todayKey);
    let targetProblem: ProblemCandidate | null = null;

    if (parsed.query) {
      const res = resolveProblemReference(parsed.query, candidates);
      if (res.kind === 'ambiguous') {
        return {
          kind: 'direct_reply',
          text: formatAmbiguousReply(res.matches),
          routing: {
            activeAgent: existingState?.activeAgent ?? 'main',
            activeProblemSlug: existingState?.activeProblemSlug ?? null,
            activeProblemTitle: null,
            lastProblemSlug: lastSlug,
          },
        };
      }
      if (res.kind === 'not_found') {
        // Handle "@tutor two sum how do I start?" where query contains title + trailing question
        let prefixMatched: ProblemCandidate | null = null;
        const words = parsed.query.split(/\s+/);
        for (let len = Math.min(words.length - 1, 6); len >= 1; len--) {
          const head = words.slice(0, len).join(' ');
          const headRes = resolveProblemReference(head, candidates);
          if (headRes.kind === 'resolved') {
            prefixMatched = headRes.problem;
            parsed.message = words.slice(len).join(' ');
            break;
          }
        }
        if (!prefixMatched) {
          return {
            kind: 'direct_reply',
            text: `I couldn't find a problem matching "${parsed.query}". Try a problem number like \`@tutor 1\` or an exact title.`,
            routing: {
              activeAgent: existingState?.activeAgent ?? 'main',
              activeProblemSlug: existingState?.activeProblemSlug ?? null,
              activeProblemTitle: null,
              lastProblemSlug: lastSlug,
            },
          };
        }
        targetProblem = prefixMatched;
      } else {
        targetProblem = res.problem;
      }
    } else {
      // Bare "@tutor" -> last discussed problem, or today's first pending problem
      if (lastSlug) {
        const hit = candidates.find((c) => c.slug === lastSlug);
        targetProblem = hit ?? { slug: lastSlug, frontendId: null, title: lastSlug };
      } else {
        const firstPending = todayItems.find((a) => a.status === 'pending') ?? todayItems[0];
        if (firstPending) {
          targetProblem = {
            slug: firstPending.slug,
            frontendId: firstPending.problem?.frontendId ?? null,
            title: firstPending.problem?.title ?? firstPending.slug,
            difficulty: firstPending.problem?.difficulty ?? null,
          };
        }
      }
    }

    if (!targetProblem) {
      return {
        kind: 'direct_reply',
        text: 'Which problem do you want help with? Try `@tutor two sum` or `@tutor 1`.',
        routing: {
          activeAgent: existingState?.activeAgent ?? 'main',
          activeProblemSlug: existingState?.activeProblemSlug ?? null,
          activeProblemTitle: null,
          lastProblemSlug: lastSlug,
        },
      };
    }

    const thread = await ensureTutorThreadForProblem(store, targetProblem.slug, todayKey);
    const label = formatProblemLabel({
      title: thread.problemTitle,
      slug: thread.problemSlug,
      frontendId: thread.frontendId ?? targetProblem.frontendId,
    });
    await store.upsertChatRoutingState(
      buildRoutingState(channel, 'tutor', thread.problemSlug, thread.problemSlug)
    );
    const routing: ChatRoutingInfo = {
      activeAgent: 'tutor',
      activeProblemSlug: thread.problemSlug,
      activeProblemTitle: label,
      lastProblemSlug: thread.problemSlug,
      switched: true,
    };

    if (!parsed.message) {
      const freshNote = thread.revisionFolded
        ? ' This problem is up for revision, so your previous chat is folded and we are starting fresh.'
        : '';
      return {
        kind: 'direct_reply',
        text: `Switched to the tutor for **${label}**.${freshNote} What are you stuck on?`,
        routing,
        thread,
      };
    }

    return {
      kind: 'run_agent',
      role: 'tutor',
      message: parsed.message,
      problemSlug: thread.problemSlug,
      thread,
      routing,
    };
  }

  // 3. Explicit UI target (e.g., user opened a specific problem Help chat in the web app)
  if (explicitTarget?.agentRole === 'tutor' && explicitTarget.problemSlug) {
    const thread = await ensureTutorThreadForProblem(store, explicitTarget.problemSlug, todayKey);
    const label = formatProblemLabel({
      title: thread.problemTitle,
      slug: thread.problemSlug,
      frontendId: thread.frontendId ?? null,
    });
    await store.upsertChatRoutingState(
      buildRoutingState(channel, 'tutor', thread.problemSlug, thread.problemSlug)
    );
    return {
      kind: 'run_agent',
      role: 'tutor',
      message: parsed.message,
      problemSlug: thread.problemSlug,
      thread,
      routing: {
        activeAgent: 'tutor',
        activeProblemSlug: thread.problemSlug,
        activeProblemTitle: label,
        lastProblemSlug: thread.problemSlug,
      },
    };
  }

  // If web UI explicitly sent from Main chat tab, keep routing on main unless message triggers handoff
  const effectiveActiveAgent: AgentRole =
    explicitTarget?.agentRole === 'main' ? 'main' : (existingState?.activeAgent ?? 'main');
  const effectiveActiveSlug =
    explicitTarget?.agentRole === 'main' ? null : (existingState?.activeProblemSlug ?? null);

  // 4. Sticky tutor mode (until @main / /main)
  if (effectiveActiveAgent === 'tutor' && effectiveActiveSlug) {
    const thread = await ensureTutorThreadForProblem(store, effectiveActiveSlug, todayKey);
    const label = formatProblemLabel({
      title: thread.problemTitle,
      slug: thread.problemSlug,
      frontendId: thread.frontendId ?? null,
    });
    return {
      kind: 'run_agent',
      role: 'tutor',
      message: parsed.message,
      problemSlug: thread.problemSlug,
      thread,
      routing: {
        activeAgent: 'tutor',
        activeProblemSlug: thread.problemSlug,
        activeProblemTitle: label,
        lastProblemSlug: thread.problemSlug,
      },
    };
  }

  // 5. Main mode: check deterministic handoff to tutor for unambiguous problem help requests
  const { candidates, todayItems } = await loadProblemCandidates(store, todayKey);
  const handoff = detectMainToTutorHandoff(parsed.message, candidates, todayItems);
  if (handoff.kind === 'ambiguous') {
    return {
      kind: 'direct_reply',
      text: formatAmbiguousReply(handoff.matches),
      routing: {
        activeAgent: 'main',
        activeProblemSlug: null,
        activeProblemTitle: null,
        lastProblemSlug: lastSlug,
      },
    };
  }
  if (handoff.kind === 'resolved') {
    const thread = await ensureTutorThreadForProblem(store, handoff.problem.slug, todayKey);
    const label = formatProblemLabel({
      title: thread.problemTitle,
      slug: thread.problemSlug,
      frontendId: thread.frontendId ?? handoff.problem.frontendId,
    });
    await store.upsertChatRoutingState(
      buildRoutingState(channel, 'tutor', thread.problemSlug, thread.problemSlug)
    );
    return {
      kind: 'run_agent',
      role: 'tutor',
      message: parsed.message,
      problemSlug: thread.problemSlug,
      thread,
      routing: {
        activeAgent: 'tutor',
        activeProblemSlug: thread.problemSlug,
        activeProblemTitle: label,
        lastProblemSlug: thread.problemSlug,
        switched: true,
        handoffNote: `Handed off to Tutor for ${label}. Use @main to return.`,
      },
    };
  }

  return {
    kind: 'run_agent',
    role: 'main',
    message: parsed.message,
    problemSlug: null,
    routing: {
      activeAgent: 'main',
      activeProblemSlug: null,
      activeProblemTitle: null,
      lastProblemSlug: lastSlug,
    },
  };
}
