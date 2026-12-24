import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, Trash2 } from 'lucide-react';
import type { AvatarMood, ChatMessage } from '../../shared/types.ts';
import { api, streamChatMessage } from '../lib/api.ts';
import { BunnyStaticMark } from './AlgorythmBunnySlot.tsx';
import { ChatMarkdown } from './ChatMarkdown.tsx';

interface ChatViewProps {
  geminiConfigured: boolean;
  bunnyAnchorRef: React.RefObject<HTMLDivElement | null>;
  onMoodChange?: (mood: AvatarMood) => void;
  onDataChanged: () => Promise<void>;
}

const STARTER_PROMPTS = [
  "What's on my plan today?",
  'Change this week to sliding window',
  'Give me a tiny first hint',
  'Which patterns should I practise?',
];

export function ChatView({
  geminiConfigured,
  bunnyAnchorRef,
  onMoodChange,
  onDataChanged,
}: ChatViewProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [working, setWorking] = useState(false);
  const [draftChanges, setDraftChanges] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    void api
      .getChat()
      .then((res) => {
        if (active) setMessages(res.messages);
      })
      .catch((err) => {
        if (active) setError(err instanceof Error ? err.message : 'Failed to load chat history.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages, draftText, working]);

  const sendMessage = async (textToSend?: string) => {
    const clean = (textToSend ?? input).trim();
    if (!clean || streaming) return;
    setError(null);
    setInput('');
    setStreaming(true);
    setDraftText('');
    setDraftChanges([]);
    setWorking(false);

    let mutated = false;

    await streamChatMessage(clean, {
      onUserSaved: (msg) => {
        setMessages((prev) => [...prev, msg]);
      },
      onDelta: (chunk) => {
        setDraftText((prev) => prev + chunk);
      },
      onToolStart: () => {
        setWorking(true);
      },
      onToolEnd: (_ev, changed) => {
        setWorking(false);
        if (changed) {
          mutated = true;
          setDraftChanges((prev) => [...prev, changed]);
        }
      },
      onDone: (assistantMsg) => {
        setMessages((prev) => [...prev, assistantMsg]);
        setDraftText('');
        setDraftChanges([]);
        setWorking(false);
        setStreaming(false);
        if (mutated) {
          void onDataChanged();
        }
      },
      onError: (msg) => {
        setError(msg);
        setDraftText('');
        setWorking(false);
        setStreaming(false);
      },
    });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void sendMessage();
    }
  };

  const handleClear = async () => {
    try {
      await api.clearChat();
      setMessages([]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear history.');
    }
  };

  const lastAssistant = [...messages].reverse().find((m) => m.role === 'assistant');
  const activeMood: AvatarMood = streaming
    ? 'thinking'
    : (lastAssistant?.mood ?? 'waiting');

  useEffect(() => {
    onMoodChange?.(activeMood);
  }, [activeMood, onMoodChange]);

  const moodLabel =
    activeMood === 'thinking'
      ? 'Thinking…'
      : activeMood === 'solved'
        ? 'Celebrating your progress'
        : activeMood === 'nudge'
          ? 'Checking in with you'
          : 'Ready for your questions and updates';

  return (
    <div className="flex h-[calc(var(--tg-viewport-height,100dvh)-142px-var(--tg-safe-top,0px)-max(env(safe-area-inset-bottom,0px),var(--tg-safe-bottom,0px)))] flex-col lg:h-[calc(var(--tg-viewport-height,100dvh)-96px)]">
      {/* Header: shared live 3D bunny docks in this anchor slot; model and tool names hidden */}
      <div className="flex items-center justify-between gap-3 border-b border-[#EBD1B8] pb-3">
        <div className="flex min-w-0 items-center gap-3">
          <div
            ref={bunnyAnchorRef}
            aria-hidden="true"
            className="h-12 w-12 shrink-0 rounded-2xl bg-[#FCEEE1]"
          />
          <div className="min-w-0">
            <h1 className="truncate text-xl font-bold tracking-tight text-[#3B2112] sm:text-2xl">
              Algorythm
            </h1>
            <p className="truncate text-xs text-[#6E4327]">{moodLabel}</p>
          </div>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => void handleClear()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-2xl bg-[#FFF9F4] px-3 py-1.5 text-sm text-[#6E4327] shadow-[0_4px_14px_-10px_rgba(122,62,24,0.22)] hover:bg-[#F7E5D5] hover:text-[#3B2112] whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Clear
          </button>
        )}
      </div>

      {!geminiConfigured && (
        <div className="mt-4 rounded-2xl bg-[#FFF2E2] px-4 py-3 text-sm text-[#6E3611]">
          Chat replies are currently paused because no AI key is configured on the server. Today&apos;s plan, sync, reminders, and check-ins keep working normally.
        </div>
      )}

      {/* Unified conversation: questions + Algorythm proactive updates */}
      <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
        {loading ? (
          <div className="space-y-3 py-6">
            <div className="h-12 w-2/3 rounded-2xl bg-[#F5DECB]" />
            <div className="ml-auto h-10 w-1/2 rounded-2xl bg-[#F2D5BC]" />
          </div>
        ) : messages.length === 0 && !streaming ? (
          <div className="rounded-3xl bg-[#FFF9F4] p-6 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)]">
            <p className="text-base font-semibold text-[#3B2112]">
              Hey! Ask me for a hint, a topic switch, or today&apos;s plan.
            </p>
            <p className="mt-1 text-sm text-[#6E4327]">
              My daily check-ins, solve celebrations, and weekly wrap-ups also land right here.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {STARTER_PROMPTS.map((prompt) => (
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
              <div className={`flex max-w-[92%] items-end gap-2 sm:max-w-[80%] ${msg.role === 'user' ? 'flex-row-reverse' : 'flex-row'}`}>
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
                ) : working ? (
                  'Checking your plan…'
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

        {error && (
          <div role="alert" className="rounded-2xl bg-[#FCECEB] px-4 py-3 text-sm text-[#991B1B]">
            {error}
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
          Message Algorythm
        </label>
        <textarea
          id="coach-chat-input"
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Message Algorythm…"
          className="max-h-36 min-h-[46px] flex-1 resize-none rounded-2xl border border-[#E6C7AC] bg-[#FFF9F4] px-4 py-3 text-sm text-[#3B2112] placeholder:text-[#A47958] focus:border-[#BF490E] focus:outline-none focus:ring-2 focus:ring-[#BF490E]/20 sm:resize-y"
        />
        <button
          type="submit"
          disabled={streaming || !input.trim()}
          aria-label="Send message"
          className="inline-flex h-[46px] w-[46px] shrink-0 items-center justify-center rounded-2xl bg-[#BF490E] text-white shadow-[0_8px_18px_-10px_rgba(191,73,14,0.55)] transition-colors hover:bg-[#A63D0A] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#BF490E]"
        >
          <ArrowUp className="h-5 w-5" aria-hidden="true" />
        </button>
      </form>
      <p className="mt-1.5 hidden text-xs text-[#6E4327] sm:block">
        Enter sends · Shift+Enter adds a new line
      </p>
    </div>
  );
}
