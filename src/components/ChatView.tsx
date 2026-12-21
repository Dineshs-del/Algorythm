import React, { useEffect, useRef, useState } from 'react';
import { ArrowUp, Trash2, Wrench } from 'lucide-react';
import type { ChatMessage, ToolEvent } from '../../shared/types.ts';
import { api, streamChatMessage } from '../lib/api.ts';

interface ChatViewProps {
  geminiConfigured: boolean;
  geminiModel: string;
  onDataChanged: () => Promise<void>;
}

const STARTER_PROMPTS = [
  "What's on my plan today?",
  'Change this week to sliding window',
  'Give me a step-by-step hint for my first problem',
  'Show my progress and weak areas',
];

export function ChatView({ geminiConfigured, geminiModel, onDataChanged }: ChatViewProps) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [loading, setLoading] = useState(true);
  const [input, setInput] = useState('');
  const [streaming, setStreaming] = useState(false);
  const [draftText, setDraftText] = useState('');
  const [activeTool, setActiveTool] = useState<string | null>(null);
  const [draftChanges, setDraftChanges] = useState<string[]>([]);
  const [draftTools, setDraftTools] = useState<ToolEvent[]>([]);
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
  }, [messages, draftText, activeTool]);

  const sendMessage = async (textToSend?: string) => {
    const clean = (textToSend ?? input).trim();
    if (!clean || streaming) return;
    setError(null);
    setInput('');
    setStreaming(true);
    setDraftText('');
    setDraftTools([]);
    setDraftChanges([]);
    setActiveTool(null);

    let mutated = false;

    await streamChatMessage(clean, {
      onUserSaved: (msg) => {
        setMessages((prev) => [...prev, msg]);
      },
      onDelta: (chunk) => {
        setDraftText((prev) => prev + chunk);
      },
      onToolStart: (name) => {
        setActiveTool(name);
      },
      onToolEnd: (ev, changed) => {
        setActiveTool(null);
        setDraftTools((prev) => [...prev, ev]);
        if (changed) {
          mutated = true;
          setDraftChanges((prev) => [...prev, changed]);
        }
      },
      onDone: (assistantMsg) => {
        setMessages((prev) => [...prev, assistantMsg]);
        setDraftText('');
        setDraftTools([]);
        setDraftChanges([]);
        setActiveTool(null);
        setStreaming(false);
        if (mutated) {
          void onDataChanged();
        }
      },
      onError: (msg) => {
        setError(msg);
        setDraftText('');
        setActiveTool(null);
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

  return (
    <div className="flex h-[calc(100dvh-148px)] flex-col lg:h-[calc(100dvh-96px)]">
      {/* Header */}
      <div className="flex items-end justify-between border-b border-[#E4E7EC] pb-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-[#111827]">Coach chat</h1>
          <p className="mt-1 text-sm text-[#6B7280]">
            Model: <span className="font-mono text-xs text-[#374151]">{geminiModel}</span>
            <span className="mx-2 text-[#D1D5DB]" aria-hidden="true">·</span>
            Tool-backed answers
          </p>
        </div>
        {messages.length > 0 && (
          <button
            type="button"
            onClick={() => void handleClear()}
            className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-[#D0D5DD] bg-white px-3 py-1.5 text-sm text-[#4B5563] hover:bg-[#F9FAFB] whitespace-nowrap shrink-0"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
            Clear
          </button>
        )}
      </div>

      {!geminiConfigured && (
        <div className="mt-4 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-sm text-[#92400E]">
          GEMINI_API_KEY is not set on this server. Today, Progress, Settings, and sync continue working without chat.
        </div>
      )}

      {/* Messages area */}
      <div className="mt-4 flex-1 space-y-4 overflow-y-auto pr-1">
        {loading ? (
          <div className="space-y-3 py-6">
            <div className="h-12 w-2/3 rounded-lg bg-[#ECEEF2]" />
            <div className="ml-auto h-10 w-1/2 rounded-lg bg-[#E4E7EC]" />
          </div>
        ) : messages.length === 0 && !streaming ? (
          <div className="rounded-xl border border-[#E4E7EC] bg-white p-6">
            <p className="text-base font-medium text-[#111827]">Ask your coach to plan, check, or hint</p>
            <p className="mt-1 text-sm text-[#6B7280]">
              Replies always read from your live database and report what changed after any edit.
            </p>
            <div className="mt-4 flex flex-wrap gap-2">
              {STARTER_PROMPTS.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  onClick={() => void sendMessage(prompt)}
                  className="min-h-[40px] rounded-lg border border-[#D0D5DD] bg-[#F9FAFB] px-3.5 py-2 text-left text-sm text-[#374151] transition-colors hover:bg-[#F3F4F6]"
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
                className={`max-w-[88%] whitespace-pre-wrap rounded-xl px-4 py-3 text-sm leading-relaxed sm:max-w-[78%] ${
                  msg.role === 'user'
                    ? 'bg-[#0F172A] text-white'
                    : 'border border-[#E4E7EC] bg-white text-[#111827]'
                }`}
              >
                {msg.content}
              </div>

              {msg.toolEvents.length > 0 && (
                <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6B7280]">
                  <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                  {msg.toolEvents.map((ev, idx) => (
                    <span key={`${msg.id}-t-${idx}`} className="font-mono">
                      {ev.name}
                      {idx < msg.toolEvents.length - 1 ? ' ·' : ''}
                    </span>
                  ))}
                </div>
              )}

              {msg.changedEntities.length > 0 && (
                <div className="mt-2 w-full max-w-[88%] rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2 text-xs text-[#166534] sm:max-w-[78%]">
                  <span className="font-semibold">What changed:</span>{' '}
                  {msg.changedEntities.join(' · ')}
                </div>
              )}
            </div>
          ))
        )}

        {streaming && (
          <div className="flex flex-col items-start space-y-2">
            {activeTool && (
              <p className="inline-flex items-center gap-1.5 text-xs text-[#4B5563]">
                <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
                Running <span className="font-mono">{activeTool}</span>…
              </p>
            )}
            {draftText && (
              <div className="max-w-[88%] whitespace-pre-wrap rounded-xl border border-[#E4E7EC] bg-white px-4 py-3 text-sm leading-relaxed text-[#111827] sm:max-w-[78%]">
                {draftText}
              </div>
            )}
            {draftTools.length > 0 && draftChanges.length > 0 && (
              <div className="w-full max-w-[88%] rounded-lg border border-[#BBF7D0] bg-[#F0FDF4] px-3.5 py-2 text-xs text-[#166534] sm:max-w-[78%]">
                <span className="font-semibold">What changed:</span> {draftChanges.join(' · ')}
              </div>
            )}
          </div>
        )}

        {error && (
          <div role="alert" className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-4 py-3 text-sm text-[#991B1B]">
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
        className="mt-3 flex items-end gap-2 border-t border-[#E4E7EC] pt-3"
      >
        <label htmlFor="coach-chat-input" className="sr-only">
          Message LeetCode Coach
        </label>
        <textarea
          id="coach-chat-input"
          rows={1}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Ask about today, change this week's topic, or request a hint…"
          className="max-h-36 min-h-[44px] flex-1 resize-y rounded-xl border border-[#D0D5DD] bg-white px-3.5 py-2.5 text-sm text-[#111827] placeholder:text-[#9CA3AF] focus:border-[#1D4ED8] focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/15"
        />
        <button
          type="submit"
          disabled={streaming || !input.trim()}
          aria-label="Send message"
          className="inline-flex h-[44px] w-[44px] shrink-0 items-center justify-center rounded-xl bg-[#0F172A] text-white transition-colors hover:bg-[#1E293B] disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1D4ED8]"
        >
          <ArrowUp className="h-5 w-5" aria-hidden="true" />
        </button>
      </form>
      <p className="mt-1.5 hidden text-xs text-[#6B7280] sm:block">
        Enter sends · Shift+Enter adds a new line
      </p>
    </div>
  );
}
