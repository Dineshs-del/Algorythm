import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowUp,
  ChevronDown,
  ChevronUp,
  FileText,
  Lightbulb,
  Lock,
  MessageSquare,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
} from 'lucide-react';
import { MAX_HINT_STEPS } from '../../shared/tutor-pedagogy.ts';
import type { AvatarMood } from '../../shared/types.ts';
import type { ChatSessionState } from '../hooks/useChatSession.ts';
import { BunnyStaticMark } from './AlgorythmBunnySlot.tsx';
import { ChatMarkdown } from './ChatMarkdown.tsx';

interface ChatViewProps {
  geminiConfigured: boolean;
  bunnyAnchorRef: React.RefObject<HTMLDivElement | null>;
  onMoodChange?: (mood: AvatarMood) => void;
  session: ChatSessionState;
}

const MAIN_STARTER_PROMPTS = [
  "What's on my plan today?",
  'How am I doing this week?',
  'Change this week to sliding window',
  'Suggest my next unsolved problems',
];

const TUTOR_STARTER_PROMPTS = [
  'I tried brute force — give me a hint',
  'Give me a 2-min Java lesson on this pattern',
  'Check my Java code',
  'What edge cases should I watch?',
];

export function ChatView({
  geminiConfigured,
  bunnyAnchorRef,
  onMoodChange,
  session,
}: ChatViewProps) {
  const {
    messages,
    loading,
    input,
    setInput,
    streaming,
    draftText,
    draftChanges,
    phase,
    error,
    failedAttempt,
    canStop,
    activeAgent,
    activeThread,
    activeStatement,
    statementError,
    patternLesson,
    foldedMessages,
    revisionFolded,
    tutorThreads,
    handoffNotice,
    openTutorChat,
    switchToMainChat,
    saveProblemStatement,
    requestHint,
    requestPatternLesson,
    sendMessage,
    stopGeneration,
    retryLast,
    clearChat,
    refreshHistory,
  } = session;

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [showThreadsPanel, setShowThreadsPanel] = useState(false);
  const [showUnfoldedHistory, setShowUnfoldedHistory] = useState(false);
  const [showStatement, setShowStatement] = useState(false);
  const [pasteDraft, setPasteDraft] = useState('');
  const [savingStatement, setSavingStatement] = useState(false);

  const isTutor = activeAgent === 'tutor' && Boolean(activeThread);
  const hintStep = Math.max(0, Math.min(MAX_HINT_STEPS, activeThread?.hintStep ?? 0));

  useEffect(() => {
    void refreshHistory();
  }, [refreshHistory]);

  useEffect(() => {
    setShowUnfoldedHistory(false);
    setShowStatement(false);
    setPasteDraft('');
  }, [activeThread?.problemSlug, revisionFolded]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, draftText, phase, error, failedAttempt]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  };

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const activeMood: AvatarMood = streaming
    ? 'thinking'
    : (lastAssistant?.mood ?? 'waiting');

  useEffect(() => {
    onMoodChange?.(activeMood);
  }, [activeMood, onMoodChange]);

  const moodLabel = streaming
    ? phase === 'checking'
      ? isTutor
        ? 'Checking your attempts…'
        : 'Checking your plan…'
      : 'Thinking…'
    : isTutor
      ? `Tutor · ${activeThread?.difficulty ? `${activeThread.difficulty} · ` : ''}Step ${hintStep}/${MAX_HINT_STEPS}`
      : activeMood === 'solved'
        ? 'Celebrating your progress'
        : activeMood === 'nudge'
          ? 'Checking in with you'
          : 'Main chat · plan, progress & changes';

  const starterPrompts = isTutor ? TUTOR_STARTER_PROMPTS : MAIN_STARTER_PROMPTS;
  const showUnansweredRetry = Boolean(!streaming && failedAttempt);
  const threadLabel = activeThread
    ? activeThread.frontendId != null
      ? `#${activeThread.frontendId} ${activeThread.problemTitle}`
      : activeThread.problemTitle
    : 'Algorythm';

  return (
    <div className="flex h-[calc(var(--tg-viewport-height,100dvh)-142px-var(--tg-safe-top,0px)-max(env(safe-area-inset-bottom,0px),var(--tg-safe-bottom,0px)))] flex-col lg:h-[calc(var(--tg-viewport-height,100dvh)-96px)]">
      {/* Header: Main chat (Algorythm) or single-problem Tutor chat */}
      <div className="flex items-center justify-between gap-2 border-b border-[#EBD1B8] pb-3">
        <div className="flex min-w-0 items-center gap-2.5">
          {isTutor && (
            <button
              type="button"
              onClick={() => void switchToMainChat()}
              aria-label="Back to main Algorythm chat"
              className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#FFF9F4] text-[#3B2112] shadow-[0_4px_14px_-10px_rgba(122,62,24,0.22)] hover:bg-[#F7E5D5]"
            >
              <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <div
            ref={bunnyAnchorRef}
            aria-hidden="true"
            className="h-11 w-11 shrink-0 rounded-2xl bg-[#FCEEE1]"
          />
          <div className="min-w-0">
            <h1 className="truncate text-lg font-bold tracking-tight text-[#3B2112] sm:text-xl">
              {isTutor ? threadLabel : 'Algorythm'}
            </h1>
            <p className="truncate text-xs text-[#6E4327]">{moodLabel}</p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {tutorThreads.length > 0 && (
            <button
              type="button"
              onClick={() => setShowThreadsPanel((prev) => !prev)}
              aria-expanded={showThreadsPanel}
              className="inline-flex min-h-[38px] items-center gap-1 rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-2.5 py-1.5 text-xs font-medium text-[#3B2112] hover:bg-[#F7E5D5] whitespace-nowrap sm:px-3 sm:text-sm"
            >
              <MessageSquare className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Question chats</span>
              <span className="tabular-nums">({tutorThreads.length})</span>
              {showThreadsPanel ? (
                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
              )}
            </button>
          )}
          {!isTutor && messages.length > 0 && (
            <button
              type="button"
              onClick={() => void clearChat()}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl bg-[#FFF9F4] px-2.5 py-1.5 text-xs text-[#6E4327] shadow-[0_4px_14px_-10px_rgba(122,62,24,0.22)] hover:bg-[#F7E5D5] hover:text-[#3B2112] whitespace-nowrap shrink-0 sm:px-3 sm:text-sm"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              <span className="hidden sm:inline">Clear</span>
            </button>
          )}
        </div>
      </div>

      {/* Expandable question chats switcher (reopen any problem tutor thread) */}
      {showThreadsPanel && tutorThreads.length > 0 && (
        <div className="mt-2.5 max-h-48 overflow-y-auto rounded-2xl border border-[#EBD1B8] bg-[#FFF9F4] p-2 shadow-[0_8px_22px_-16px_rgba(122,62,24,0.2)]">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                setShowThreadsPanel(false);
                void switchToMainChat();
              }}
              className={`rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                !isTutor
                  ? 'bg-[#BF490E] text-white'
                  : 'bg-[#F6DEC8] text-[#3B2112] hover:bg-[#F0CFB1]'
              }`}
            >
              Main chat (Algorythm)
            </button>
            {tutorThreads.map((t) => {
              const selected = isTutor && activeThread?.problemSlug === t.problemSlug;
              const name =
                t.frontendId != null ? `#${t.frontendId} ${t.problemTitle}` : t.problemTitle;
              return (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => {
                    setShowThreadsPanel(false);
                    void openTutorChat(t.problemSlug);
                  }}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-medium transition-colors ${
                    selected
                      ? 'bg-[#BF490E] text-white'
                      : 'bg-[#FCEEE1] text-[#3B2112] hover:bg-[#F0CFB1]'
                  }`}
                >
                  <span className="truncate">{name}</span>
                  {t.revisionFolded && (
                    <span
                      className={`shrink-0 text-[10px] font-semibold ${
                        selected ? 'text-[#FFE8D6]' : 'text-[#9A3808]'
                      }`}
                    >
                      Revision
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {handoffNotice && (
        <div
          role="status"
          className="mt-3 rounded-2xl bg-[#FFF2E2] px-4 py-2 text-xs font-medium text-[#6E3611]"
        >
          {handoffNotice}
        </div>
      )}

      {!geminiConfigured && (
        <div className="mt-3 rounded-2xl bg-[#FFF2E2] px-4 py-3 text-sm text-[#6E3611]">
          Chat replies are currently paused because no AI key is configured on the server. Today&apos;s plan, sync, reminders, and check-ins keep working normally.
        </div>
      )}

      {/* Conversation area */}
      <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
        {/* Problem statement card (collapsible when fetched/pasted, paste form if unavailable) */}
        {isTutor && activeThread && (
          activeStatement ? (
            <div className="rounded-2xl border border-[#EBD1B8] bg-[#FFF9F4]">
              <button
                type="button"
                onClick={() => setShowStatement((prev) => !prev)}
                aria-expanded={showStatement}
                className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs font-medium text-[#3B2112] hover:bg-[#FCEEE1] rounded-2xl transition-colors"
              >
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="h-3.5 w-3.5 shrink-0 text-[#9A3808]" aria-hidden="true" />
                  <span className="truncate">Problem statement</span>
                  <span className="shrink-0 text-[11px] font-normal text-[#6E4327]">
                    {activeStatement.source === 'user_pasted' ? 'Pasted by you' : 'From LeetCode'}
                  </span>
                </span>
                {showStatement ? (
                  <ChevronUp className="h-4 w-4 shrink-0 text-[#6E4327]" aria-hidden="true" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-[#6E4327]" aria-hidden="true" />
                )}
              </button>
              {showStatement && (
                <div className="max-h-72 space-y-3 overflow-y-auto border-t border-[#EBD1B8] px-4 py-3 text-xs leading-relaxed text-[#3B2112]">
                  <p className="whitespace-pre-wrap">{activeStatement.statementText}</p>
                  {activeStatement.examplesText && (
                    <div>
                      <p className="mb-1 font-semibold text-[#6E4327]">Examples</p>
                      <pre className="whitespace-pre-wrap rounded-xl bg-[#FAF0E6] p-2.5 font-mono text-[11px] text-[#3B2112]">
                        {activeStatement.examplesText}
                      </pre>
                    </div>
                  )}
                  {activeStatement.constraintsText && (
                    <div>
                      <p className="mb-1 font-semibold text-[#6E4327]">Constraints</p>
                      <p className="whitespace-pre-wrap text-[#6E4327]">
                        {activeStatement.constraintsText}
                      </p>
                    </div>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="rounded-2xl border border-[#E6C7AC] bg-[#FFF2E2] px-4 py-3 text-xs text-[#6E3611]">
              <p className="font-semibold text-[#3B2112]">
                Could not fetch this problem from LeetCode — paste it below so I don&apos;t guess.
              </p>
              {statementError && (
                <p className="mt-0.5 text-[11px] text-[#6E4327]">{statementError}</p>
              )}
              <textarea
                rows={3}
                value={pasteDraft}
                onChange={(e) => setPasteDraft(e.target.value)}
                placeholder="Paste the problem description, examples, and constraints…"
                aria-label="Paste LeetCode problem statement"
                className="mt-2 w-full resize-y rounded-xl border border-[#E6C7AC] bg-[#FFF9F4] px-3 py-2 text-xs text-[#3B2112] placeholder:text-[#A47958] focus:border-[#BF490E] focus:outline-none focus:ring-2 focus:ring-[#BF490E]/20"
              />
              <div className="mt-2 flex justify-end">
                <button
                  type="button"
                  disabled={savingStatement || pasteDraft.trim().length < 10}
                  onClick={async () => {
                    if (!activeThread) return;
                    setSavingStatement(true);
                    try {
                      const ok = await saveProblemStatement(activeThread.problemSlug, pasteDraft);
                      if (ok) {
                        setPasteDraft('');
                        setShowStatement(false);
                      }
                    } finally {
                      setSavingStatement(false);
                    }
                  }}
                  className="inline-flex min-h-[34px] items-center rounded-xl bg-[#BF490E] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#A63D0A] disabled:opacity-40"
                >
                  {savingStatement ? 'Saving…' : 'Save statement'}
                </button>
              </div>
            </div>
          )
        )}

        {/* Under-2-minute pattern lesson offer before the first problem of a new pattern */}
        {isTutor && patternLesson?.needed && patternLesson.patternName && !activeThread?.lessonOffered && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[#EBD1B8] bg-[#FCEEE1] px-4 py-2.5 text-xs text-[#3B2112]">
            <div className="flex min-w-0 items-center gap-2">
              <Sparkles className="h-4 w-4 shrink-0 text-[#9A3808]" aria-hidden="true" />
              <span>
                First <strong>{patternLesson.patternName}</strong> problem — want a quick 2-minute Java lesson first?
              </span>
            </div>
            <button
              type="button"
              disabled={streaming}
              onClick={() => void requestPatternLesson()}
              className="inline-flex min-h-[34px] shrink-0 items-center rounded-xl bg-[#BF490E] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#A63D0A] disabled:opacity-40"
            >
              2-min lesson
            </button>
          </div>
        )}

        {/* Revision folding banner (locks previous chat until revision is solved again) */}
        {isTutor && revisionFolded && (
          <div className="flex items-start gap-2.5 rounded-2xl bg-[#FFF2E2] px-4 py-3 text-xs text-[#6E3611]">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#9A3808]" aria-hidden="true" />
            <div>
              <p className="font-semibold text-[#3B2112]">Revision mode — fresh start</p>
              <p className="mt-0.5">
                Your previous chat for this problem is folded until you solve this revision again. Hints start fresh without repeating the old solution.
              </p>
            </div>
          </div>
        )}

        {/* Unfolded older cycles once the problem's revision has been solved again */}
        {isTutor && !revisionFolded && foldedMessages.length > 0 && (
          <div className="rounded-2xl border border-[#EBD1B8] bg-[#FFF9F4]">
            <button
              type="button"
              onClick={() => setShowUnfoldedHistory((prev) => !prev)}
              className="flex w-full items-center justify-between px-4 py-2.5 text-xs font-medium text-[#6E4327] hover:text-[#3B2112]"
            >
              <span>Previous attempt ({foldedMessages.length} messages)</span>
              {showUnfoldedHistory ? (
                <ChevronUp className="h-4 w-4" aria-hidden="true" />
              ) : (
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
              )}
            </button>
            {showUnfoldedHistory && (
              <div className="space-y-3 border-t border-[#EBD1B8] px-4 py-3 opacity-85">
                {foldedMessages.map((msg) => (
                  <div
                    key={msg.id}
                    className={`rounded-2xl px-3.5 py-2 text-xs leading-relaxed ${
                      msg.role === 'user'
                        ? 'ml-6 bg-[#F2D5BC] text-[#3B2112]'
                        : 'mr-6 bg-[#FAF0E6] text-[#3B2112]'
                    }`}
                  >
                    <ChatMarkdown content={msg.content} />
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {loading ? (
          <div className="space-y-3 py-6">
            <div className="h-12 w-2/3 rounded-2xl bg-[#F5DECB]" />
            <div className="ml-auto h-10 w-1/2 rounded-2xl bg-[#F2D5BC]" />
          </div>
        ) : messages.length === 0 && !streaming ? (
          <div className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
            <p className="text-base font-semibold text-[#3B2112]">
              {isTutor
                ? `Let's work through ${threadLabel} step by step.`
                : "Hey! Ask about your plan, progress, or a topic switch."}
            </p>
            <p className="mt-1 text-sm text-[#6E4327]">
              {isTutor
                ? 'This tutor stays strictly on this problem and uses Java for code. Type @main anytime to return to your plan.'
                : 'For problem hints, tap Help on any problem or type @tutor two sum. My reminders and Monday reviews also land here.'}
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {starterPrompts.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendMessage(prompt)}
                  className="min-h-[40px] rounded-2xl bg-[#F6DEC8] px-3.5 py-2 text-left text-sm font-medium text-[#3B2112] transition-colors hover:bg-[#F0CFB1]"
                >
                  {prompt}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((msg) => (
            <div
              key={msg.id}
              className={`flex flex-col ${msg.role === 'user' ? 'items-end' : 'items-start'}`}
            >
              <div
                className={`flex max-w-[92%] items-end gap-2 sm:max-w-[80%] ${
                  msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'
                }`}
              >
                {msg.role === 'assistant' && (
                  <BunnyStaticMark className="mb-0.5 h-7 w-7 shrink-0 rounded-xl" />
                )}
                <div
                  className={`min-w-0 rounded-3xl px-4 py-3 text-sm leading-relaxed ${
                    msg.role === 'user'
                      ? 'whitespace-pre-wrap bg-[#BF490E] text-white shadow-[0_8px_18px_-10px_rgba(191,73,14,0.45)]'
                      : 'bg-[#FFF9F4] text-[#3B2112] shadow-[0_8px_22px_-14px_rgba(122,62,24,0.2)]'
                  }`}
                >
                  {msg.origin === 'proactive' && (
                    <span className="mb-1 block text-[11px] font-medium text-[#9A3808]">
                      Algorythm update
                    </span>
                  )}
                  {msg.role === 'assistant' ? (
                    <ChatMarkdown content={msg.content} />
                  ) : (
                    msg.content
                  )}
                </div>
              </div>

              {msg.changedEntities.length > 0 && (
                <div className="mt-2 ml-9 max-w-[84%] rounded-2xl bg-[#EAF5EE] px-3.5 py-2 text-xs text-[#1E6B42] sm:max-w-[74%]">
                  <span className="font-semibold">What changed:</span>{' '}
                  {msg.changedEntities.join(' · ')}
                </div>
              )}
            </div>
          ))
        )}

        {streaming && (
          <div className="flex flex-col items-start space-y-2">
            <div className="flex max-w-[92%] items-end gap-2 sm:max-w-[80%]">
              <BunnyStaticMark className="mb-0.5 h-7 w-7 shrink-0 rounded-xl" />
              <div className="min-w-0 rounded-3xl bg-[#FFF9F4] px-4 py-3 text-sm leading-relaxed text-[#3B2112] shadow-[0_8px_22px_-14px_rgba(122,62,24,0.2)]">
                {draftText ? (
                  <ChatMarkdown content={draftText} streaming />
                ) : phase === 'checking' ? (
                  isTutor ? 'Checking your attempts…' : 'Checking your plan…'
                ) : (
                  'Thinking…'
                )}
              </div>
            </div>
            {draftChanges.length > 0 && (
              <div className="ml-9 max-w-[84%] rounded-2xl bg-[#EAF5EE] px-3.5 py-2 text-xs text-[#1E6B42] sm:max-w-[74%]">
                <span className="font-semibold">What changed:</span> {draftChanges.join(' · ')}
              </div>
            )}
          </div>
        )}

        {(error || showUnansweredRetry) && (
          <div className="space-y-2">
            {failedAttempt && failedAttempt.changedEntities.length > 0 && (
              <div className="rounded-2xl bg-[#EAF5EE] px-3.5 py-2 text-xs text-[#1E6B42]">
                <span className="font-semibold">What changed:</span>{' '}
                {failedAttempt.changedEntities.join(' · ')}
              </div>
            )}
            <div
              role={error ? 'alert' : 'status'}
              className={`flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3 text-sm ${
                error
                  ? 'bg-[#FCECEB] text-[#991B1B]'
                  : 'bg-[#FFF2E2] text-[#6E3611]'
              }`}
            >
              <span className="min-w-0 flex-1">
                {error ||
                  (failedAttempt?.mutated
                    ? 'That last message has changes saved but no final reply yet. Retry will finish without repeating them.'
                    : 'Your last message did not get a reply yet.')}
              </span>
              {failedAttempt && (
                <button
                  type="button"
                  onClick={retryLast}
                  disabled={streaming}
                  className={`inline-flex min-h-[36px] shrink-0 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold text-white transition-colors disabled:opacity-40 ${
                    error ? 'bg-[#991B1B] hover:bg-[#7F1D1D]' : 'bg-[#BF490E] hover:bg-[#A63D0A]'
                  }`}
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Retry
                </button>
              )}
            </div>
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {/* Composer */}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void sendMessage();
        }}
        className="mt-3 flex items-end gap-2 border-t border-[#EBD1B8] pt-3"
      >
        <label htmlFor="coach-chat-input" className="sr-only">
          {isTutor ? `Ask tutor about ${threadLabel}` : 'Message Algorythm'}
        </label>
        <textarea
          id="coach-chat-input"
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            isTutor
              ? `Ask about ${activeThread?.problemTitle ?? 'this problem'}… (or @main)`
              : 'Message Algorythm… (or @tutor two sum)'
          }
          className="max-h-36 min-h-[46px] flex-1 resize-none rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-4 py-3 text-sm text-[#3B2112] placeholder:text-[#A47958] focus:border-[#BF490E] focus:outline-none focus:ring-2 focus:ring-[#BF490E]/20 sm:resize-y"
        />
        {isTutor && !streaming && (
          <button
            type="button"
            disabled={hintStep >= MAX_HINT_STEPS}
            onClick={() => void requestHint()}
            aria-label={
              hintStep >= MAX_HINT_STEPS
                ? 'All 5 hints used'
                : `Get next hint (step ${hintStep + 1} of ${MAX_HINT_STEPS})`
            }
            className="inline-flex h-[46px] shrink-0 items-center gap-1 rounded-2xl border border-[#E6C7AC] bg-[#FFF2E2] px-2.5 text-xs font-semibold text-[#6E3611] transition-colors hover:bg-[#F6DEC8] disabled:opacity-45 sm:px-3"
          >
            <Lightbulb className="h-4 w-4 shrink-0 text-[#9A3808]" aria-hidden="true" />
            <span className="tabular-nums">
              {hintStep === 0 ? 'Hint' : hintStep >= MAX_HINT_STEPS ? `${MAX_HINT_STEPS}/${MAX_HINT_STEPS}` : `Hint ${hintStep}/${MAX_HINT_STEPS}`}
            </span>
          </button>
        )}
        {streaming ? (
          <button
            type="button"
            disabled={!canStop}
            onClick={() => void stopGeneration()}
            aria-label="Stop reply"
            className="inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-2xl bg-[#6E4327] text-white shadow-[0_8px_18px_-10px_rgba(59,33,18,0.45)] transition-colors hover:bg-[#3B2112] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#3B2112]"
          >
            <Square className="h-4 w-4 fill-current" aria-hidden="true" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={!input.trim()}
            aria-label="Send message"
            className="inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-2xl bg-[#BF490E] text-white shadow-[0_8px_18px_-10px_rgba(191,73,14,0.55)] transition-colors hover:bg-[#A63D0A] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BF490E]"
          >
            <ArrowUp className="h-5 w-5" aria-hidden="true" />
          </button>
        )}
      </form>
      <p className="mt-1.5 hidden text-xs text-[#6E4327] sm:block">
        {streaming
          ? 'You can switch tabs or close the app — Algorythm keeps finishing this reply.'
          : isTutor
            ? 'Enter sends · Java by default · Tap Hint for one step at a time · Type @main to return'
            : 'Enter sends · Type @tutor <problem> to open a problem tutor'}
      </p>
    </div>
  );
}
