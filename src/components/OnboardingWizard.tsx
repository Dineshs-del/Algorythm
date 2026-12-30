import { useMemo, useState } from 'react';
import { ArrowLeft, ArrowRight, CheckCircle2, X } from 'lucide-react';
import { ONBOARDING_QUESTIONS } from '../../shared/learning-system.ts';
import type {
  ConfidenceLevel,
  JavaConfidence,
  LearnerLevel,
  TopicDefinition,
} from '../../shared/types.ts';
import { api } from '../lib/api.ts';

interface OnboardingWizardProps {
  topics: TopicDefinition[];
  solvedCount: number;
  initialProfile?: {
    javaConfidence?: JavaConfidence;
    topicConfidence?: Record<string, ConfidenceLevel>;
    minutesPerEvening?: number;
    placementStart?: string;
    placementEnd?: string;
    selectedLevel?: LearnerLevel;
  } | null;
  canClose?: boolean;
  onComplete: () => Promise<void>;
  onClose?: () => void;
}

const JAVA_OPTIONS: Array<{ value: JavaConfidence; title: string; desc: string }> = [
  { value: 'beginner', title: 'Learning Java', desc: 'Still getting comfortable with syntax & collections.' },
  { value: 'comfortable', title: 'Comfortable', desc: 'Know HashMap, ArrayList, loops & recursion.' },
  { value: 'strong', title: 'Strong in Java', desc: 'Write clean OOP, generics & PriorityQueue fast.' },
];

const TOPIC_LEVELS: Array<{ value: ConfidenceLevel; label: string }> = [
  { value: 'new', label: 'New' },
  { value: 'rusty', label: 'Rusty' },
  { value: 'comfortable', label: 'Solid' },
];

const LEVEL_CHOICES: Array<{ value: LearnerLevel; label: string }> = [
  { value: 'beginner', label: 'Beginner' },
  { value: 'intermediate', label: 'Intermediate' },
  { value: 'advanced', label: 'Advanced' },
];

export function OnboardingWizard({
  topics,
  solvedCount,
  initialProfile,
  canClose = false,
  onComplete,
  onClose,
}: OnboardingWizardProps) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [javaConfidence, setJavaConfidence] = useState<JavaConfidence>(
    initialProfile?.javaConfidence ?? 'comfortable'
  );
  const [topicConfidence, setTopicConfidence] = useState<Record<string, ConfidenceLevel>>(() => {
    const init: Record<string, ConfidenceLevel> = {};
    for (const t of topics) {
      init[t.topicSlug] = initialProfile?.topicConfidence?.[t.topicSlug] ?? 'rusty';
    }
    return init;
  });
  const [minutesPerEvening, setMinutesPerEvening] = useState<number>(
    initialProfile?.minutesPerEvening ?? 75
  );
  const [placementStart, setPlacementStart] = useState<string>(
    initialProfile?.placementStart ?? '2027-08-01'
  );
  const [placementEnd, setPlacementEnd] = useState<string>(
    initialProfile?.placementEnd ?? '2028-05-31'
  );
  const [quizAnswers, setQuizAnswers] = useState<Record<string, string>>({});
  const [levelOverride, setLevelOverride] = useState<LearnerLevel | null>(
    initialProfile?.selectedLevel ?? null
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const previewEstimate = useMemo((): LearnerLevel => {
    let score = javaConfidence === 'strong' ? 3 : javaConfidence === 'comfortable' ? 1.5 : 0;
    for (const q of ONBOARDING_QUESTIONS) {
      if (quizAnswers[q.id] === q.correctOptionId) score += 1.25;
    }
    const vals = Object.values(topicConfidence);
    const avg =
      vals.length > 0
        ? vals.reduce((acc, v) => acc + (v === 'comfortable' ? 2 : v === 'rusty' ? 1 : 0), 0) /
          vals.length
        : 0;
    score += avg * 2;
    if (solvedCount >= 120) score += 3;
    else if (solvedCount >= 40) score += 2;
    else if (solvedCount >= 10) score += 1;
    if (score >= 7.5) return 'advanced';
    if (score >= 3.5) return 'intermediate';
    return 'beginner';
  }, [javaConfidence, quizAnswers, topicConfidence, solvedCount]);

  const effectiveLevel = levelOverride ?? previewEstimate;

  const handleFinish = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.completeOnboarding({
        javaConfidence,
        topicConfidence,
        minutesPerEvening,
        placementStart,
        placementEnd,
        quizAnswers,
        levelOverride: effectiveLevel,
      });
      await onComplete();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save setup.');
    } finally {
      setSaving(false);
    }
  };

  const handleSkip = async () => {
    setSaving(true);
    try {
      await api.completeOnboarding({
        javaConfidence,
        topicConfidence,
        minutesPerEvening,
        placementStart,
        placementEnd,
        quizAnswers,
        skip: true,
      });
      await onComplete();
    } catch {
      onClose?.();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="First-run setup"
      className="fixed inset-0 z-50 flex items-end justify-center bg-[#3B2112]/40 p-0 backdrop-blur-[2px] sm:items-center sm:p-4"
    >
      <div className="flex max-h-[92dvh] w-full max-w-xl flex-col overflow-hidden rounded-t-3xl bg-[#FFF9F4] shadow-2xl sm:rounded-3xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#F1DEC9] px-5 py-4 sm:px-6">
          <div>
            <p className="text-xs font-medium text-[#9A3808]">Step {step} of 3 · Personalize Algorythm</p>
            <h2 className="mt-0.5 text-lg font-bold text-[#3B2112] sm:text-xl">
              {step === 1
                ? 'Your Java & topic baseline'
                : step === 2
                  ? 'Evening time & placement window'
                  : '3-question level check'}
            </h2>
          </div>
          {canClose && onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close setup"
              className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-xl text-[#6E4327] hover:bg-[#FCEEE1]"
            >
              <X className="h-5 w-5" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4 sm:px-6 sm:py-5">
          {error && (
            <div role="alert" className="rounded-2xl bg-[#FCECEB] px-3.5 py-2.5 text-sm text-[#991B1B]">
              {error}
            </div>
          )}

          {step === 1 && (
            <>
              <div>
                <p className="text-sm font-semibold text-[#3B2112]">How comfortable are you in Java?</p>
                <div className="mt-2.5 grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {JAVA_OPTIONS.map((opt) => {
                    const selected = javaConfidence === opt.value;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => setJavaConfidence(opt.value)}
                        className={`rounded-2xl border p-3 text-left transition-colors ${
                          selected
                            ? 'border-[#BF490E] bg-[#FCEEE1]'
                            : 'border-[#E6C7AC] bg-white hover:bg-[#FFF6EE]'
                        }`}
                      >
                        <p className="text-sm font-semibold text-[#3B2112]">{opt.title}</p>
                        <p className="mt-0.5 text-xs text-[#6E4327]">{opt.desc}</p>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <p className="text-sm font-semibold text-[#3B2112]">Where do you stand on each topic?</p>
                <div className="mt-2 divide-y divide-[#F1DEC9] rounded-2xl border border-[#F1DEC9] bg-white px-3">
                  {topics.map((t) => {
                    const val = topicConfidence[t.topicSlug] ?? 'rusty';
                    return (
                      <div key={t.topicSlug} className="flex items-center justify-between gap-2 py-2.5">
                        <span className="truncate text-sm text-[#3B2112]">{t.name}</span>
                        <div className="flex shrink-0 gap-1">
                          {TOPIC_LEVELS.map((lvl) => (
                            <button
                              key={lvl.value}
                              type="button"
                              onClick={() =>
                                setTopicConfidence((prev) => ({
                                  ...prev,
                                  [t.topicSlug]: lvl.value,
                                }))
                              }
                              className={`min-h-[30px] rounded-xl px-2.5 text-xs font-medium transition-colors ${
                                val === lvl.value
                                  ? 'bg-[#BF490E] text-white'
                                  : 'bg-[#FCEEE1] text-[#6E4327] hover:bg-[#F5D8BD]'
                              }`}
                            >
                              {lvl.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </>
          )}

          {step === 2 && (
            <div className="space-y-5">
              <div>
                <label htmlFor="setup-mins" className="block text-sm font-semibold text-[#3B2112]">
                  Minutes per evening after 6:30 PM IST
                </label>
                <div className="mt-2 flex items-center gap-3">
                  <input
                    id="setup-mins"
                    type="range"
                    min={30}
                    max={180}
                    step={15}
                    value={minutesPerEvening}
                    onChange={(e) => setMinutesPerEvening(Number(e.target.value))}
                    className="flex-1 accent-[#BF490E]"
                  />
                  <span className="w-20 rounded-xl bg-[#FCEEE1] px-2.5 py-1.5 text-center font-mono text-sm font-semibold tabular-nums text-[#9A3808]">
                    {minutesPerEvening}m
                  </span>
                </div>
                <p className="mt-1.5 text-xs text-[#6E4327]">
                  Recommended pace: {minutesPerEvening >= 120 ? 3 : minutesPerEvening >= 75 ? 2 : 1} problem(s)/evening.
                </p>
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div>
                  <label htmlFor="placement-start" className="block text-sm font-semibold text-[#3B2112]">
                    Placement window starts
                  </label>
                  <input
                    id="placement-start"
                    type="date"
                    value={placementStart}
                    onChange={(e) => setPlacementStart(e.target.value)}
                    className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
                  />
                </div>
                <div>
                  <label htmlFor="placement-end" className="block text-sm font-semibold text-[#3B2112]">
                    Placement window ends
                  </label>
                  <input
                    id="placement-end"
                    type="date"
                    value={placementEnd}
                    onChange={(e) => setPlacementEnd(e.target.value)}
                    className="mt-1.5 min-h-[42px] w-full rounded-2xl border border-[#E6C7AC] bg-white px-3.5 py-2 font-mono text-sm text-[#3B2112]"
                  />
                </div>
              </div>
              <p className="text-xs text-[#6E4327]">
                Used to pace your 4-phase roadmap (Foundation, Core Patterns, Mixed Practice, Mock Interviews).
              </p>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4">
              {ONBOARDING_QUESTIONS.map((q, idx) => (
                <div key={q.id} className="rounded-2xl border border-[#F1DEC9] bg-white p-3.5">
                  <p className="text-sm font-semibold text-[#3B2112]">
                    {idx + 1}. {q.prompt}
                  </p>
                  <div className="mt-2.5 grid grid-cols-1 gap-1.5">
                    {q.options.map((opt) => {
                      const picked = quizAnswers[q.id] === opt.id;
                      return (
                        <button
                          key={opt.id}
                          type="button"
                          onClick={() => setQuizAnswers((prev) => ({ ...prev, [q.id]: opt.id }))}
                          className={`min-h-[38px] rounded-xl border px-3 py-2 text-left text-xs transition-colors sm:text-sm ${
                            picked
                              ? 'border-[#BF490E] bg-[#FCEEE1] font-medium text-[#3B2112]'
                              : 'border-[#E6C7AC] bg-[#FFFDFB] text-[#6E4327] hover:bg-[#FFF6EE]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}

              <div className="rounded-2xl bg-[#FCEEE1] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-[#3B2112]">
                  <CheckCircle2 className="h-4 w-4 text-[#BF490E]" />
                  Estimated level: <span className="capitalize text-[#9A3808]">{previewEstimate}</span>
                  <span className="text-xs font-normal text-[#6E4327]">
                    ({solvedCount} solved tracked)
                  </span>
                </div>
                <p className="mt-1 text-xs text-[#6E4327]">
                  You can adjust this if it feels off:
                </p>
                <div className="mt-2.5 flex flex-wrap gap-2">
                  {LEVEL_CHOICES.map((lvl) => (
                    <button
                      key={lvl.value}
                      type="button"
                      onClick={() => setLevelOverride(lvl.value)}
                      className={`min-h-[36px] rounded-xl px-3.5 text-xs font-semibold transition-colors ${
                        effectiveLevel === lvl.value
                          ? 'bg-[#BF490E] text-white'
                          : 'bg-white text-[#6E4327] hover:bg-[#FFF6EE]'
                      }`}
                    >
                      {lvl.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-2 border-t border-[#F1DEC9] bg-[#FFF9F4] px-5 py-3.5 sm:px-6">
          {step === 1 ? (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleSkip()}
              className="min-h-[40px] rounded-2xl px-3 text-xs font-medium text-[#6E4327] hover:bg-[#FCEEE1] sm:text-sm"
            >
              Skip for now
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setStep((s) => (s === 3 ? 2 : 1))}
              className="inline-flex min-h-[40px] items-center gap-1 rounded-2xl border border-[#E6C7AC] bg-white px-3.5 text-sm font-medium text-[#3B2112] hover:bg-[#F7E5D5]"
            >
              <ArrowLeft className="h-4 w-4" />
              Back
            </button>
          )}

          {step < 3 ? (
            <button
              type="button"
              onClick={() => setStep((s) => (s === 1 ? 2 : 3))}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 text-sm font-semibold text-white hover:bg-[#A63D0A]"
            >
              Next
              <ArrowRight className="h-4 w-4" />
            </button>
          ) : (
            <button
              type="button"
              disabled={saving}
              onClick={() => void handleFinish()}
              className="inline-flex min-h-[40px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-5 text-sm font-semibold text-white hover:bg-[#A63D0A] disabled:opacity-50"
            >
              {saving ? 'Saving…' : 'Save & start'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
