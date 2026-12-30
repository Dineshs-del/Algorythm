import { useEffect, useState } from 'react';
import { CheckCircle2, HelpCircle, RotateCcw, XCircle } from 'lucide-react';
import { formatIstTimestamp } from '../../shared/timezone.ts';
import type { QuizQuestion, QuizSessionRecord } from '../../shared/types.ts';
import { api } from '../lib/api.ts';

export function QuizView() {
  const [questions, setQuestions] = useState<QuizQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [index, setIndex] = useState(0);
  const [result, setResult] = useState<QuizSessionRecord | null>(null);
  const [history, setHistory] = useState<QuizSessionRecord[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadQuiz = async () => {
    setLoading(true);
    setError(null);
    setResult(null);
    setAnswers({});
    setIndex(0);
    try {
      const [quizRes, histRes] = await Promise.all([api.generateQuiz(), api.getQuizHistory()]);
      setQuestions(quizRes.questions);
      setHistory(histRes.history);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load quiz.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadQuiz();
  }, []);

  const current = questions[index];
  const selectedForCurrent = current ? answers[current.id] : undefined;

  const handleSelect = (option: string) => {
    if (!current || selectedForCurrent) return;
    setAnswers((prev) => ({ ...prev, [current.id]: option }));
  };

  const handleNextOrFinish = async () => {
    if (!current) return;
    if (index < questions.length - 1) {
      setIndex((i) => i + 1);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await api.submitQuiz({ questions, answers });
      setResult(res.session);
      setHistory(res.history);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save quiz score.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      <section className="rounded-3xl bg-[#FFF9F4] p-5 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <p className="inline-flex items-center gap-1.5 text-xs font-medium text-[#9A3808]">
              <HelpCircle className="h-3.5 w-3.5" aria-hidden="true" />
              Pattern recognition · 5 questions
            </p>
            <h2 className="mt-1 text-lg font-bold text-[#3B2112]">Quiz me</h2>
          </div>
          {!result && questions.length > 0 && (
            <span className="font-mono text-xs font-semibold tabular-nums text-[#6E4327]">
              {index + 1} / {questions.length}
            </span>
          )}
        </div>

        {error && (
          <p role="alert" className="mt-3 rounded-2xl bg-[#FCECEB] px-3.5 py-2.5 text-sm text-[#991B1B]">
            {error}
          </p>
        )}

        {loading ? (
          <p className="mt-4 text-sm text-[#6E4327]">Loading 5 pattern questions…</p>
        ) : result ? (
          <div className="mt-4 space-y-4">
            <div className="rounded-2xl bg-[#FCEEE1] p-4 text-center">
              <p className="font-mono text-3xl font-bold tabular-nums text-[#BF490E]">
                {result.score} / {result.total}
              </p>
              <p className="mt-1 text-sm text-[#3B2112]">
                {result.score === result.total
                  ? 'Sharp pattern instincts!'
                  : result.score >= 3
                    ? 'Solid read — review the misses below.'
                    : 'Good warm-up — patterns click faster with spaced reps.'}
              </p>
            </div>

            <div className="space-y-2.5">
              {result.results.map((r, i) => (
                <div key={r.questionId} className="rounded-2xl border border-[#F1DEC9] bg-white p-3.5 text-sm">
                  <div className="flex items-start gap-2">
                    {r.isCorrect ? (
                      <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-[#1E6B42]" />
                    ) : (
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-[#A12622]" />
                    )}
                    <div className="min-w-0">
                      <p className="font-medium text-[#3B2112]">
                        {i + 1}. {r.clue}
                      </p>
                      <p className="mt-1 text-xs text-[#6E4327]">
                        Your pick: <strong className={r.isCorrect ? 'text-[#1E6B42]' : 'text-[#A12622]'}>{r.selectedPattern || 'None'}</strong>
                        {!r.isCorrect && (
                          <>
                            {' · '}Correct: <strong className="text-[#1E6B42]">{r.correctPattern}</strong>
                          </>
                        )}
                      </p>
                      <p className="mt-1 text-xs text-[#6E4327]">{r.explanation}</p>
                    </div>
                  </div>
                </div>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void loadQuiz()}
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A63D0A]"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Play another 5
            </button>
          </div>
        ) : current ? (
          <div className="mt-4 space-y-4">
            <p className="rounded-2xl bg-white p-4 text-sm font-medium leading-relaxed text-[#3B2112] shadow-sm sm:text-base">
              {current.clue}
            </p>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {current.options.map((opt) => {
                const isSelected = selectedForCurrent === opt;
                const isCorrect = opt === current.correctPattern;
                let style = 'border-[#E6C7AC] bg-white text-[#3B2112] hover:bg-[#FCEEE1]';
                if (selectedForCurrent) {
                  if (isCorrect) style = 'border-[#1E6B42] bg-[#EAF7EF] text-[#1E6B42] font-semibold';
                  else if (isSelected) style = 'border-[#A12622] bg-[#FCECEB] text-[#A12622]';
                  else style = 'border-[#F1DEC9] bg-[#FAF4EE] text-[#8C6447]';
                }
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={Boolean(selectedForCurrent)}
                    onClick={() => handleSelect(opt)}
                    className={`min-h-[46px] rounded-2xl border px-4 py-2.5 text-left text-sm transition-colors ${style}`}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>

            {selectedForCurrent && (
              <div className="space-y-3 rounded-2xl bg-[#FFF2E2] p-4">
                <p className="text-sm text-[#3B2112]">
                  <strong
                    className={
                      selectedForCurrent === current.correctPattern
                        ? 'text-[#1E6B42]'
                        : 'text-[#A12622]'
                    }
                  >
                    {selectedForCurrent === current.correctPattern ? 'Correct!' : 'Not quite.'}
                  </strong>{' '}
                  {current.explanation}
                </p>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleNextOrFinish()}
                  className="min-h-[40px] rounded-2xl bg-[#BF490E] px-4 py-2 text-sm font-semibold text-white hover:bg-[#A63D0A] disabled:opacity-50"
                >
                  {submitting
                    ? 'Saving…'
                    : index < questions.length - 1
                      ? 'Next question'
                      : 'See my score'}
                </button>
              </div>
            )}
          </div>
        ) : null}
      </section>

      {history.length > 0 && (
        <section className="rounded-3xl bg-[#FFF9F4] p-5 shadow-[0_10px_30px_-14px_rgba(122,62,24,0.16)] sm:p-6">
          <h3 className="text-sm font-bold text-[#3B2112]">Recent quizzes</h3>
          <ul className="mt-3 divide-y divide-[#F1DEC9] text-sm">
            {history.slice(0, 6).map((h) => (
              <li key={h.id} className="flex items-center justify-between py-2">
                <span className="text-xs text-[#6E4327]">{formatIstTimestamp(h.completedAt)}</span>
                <span className="font-mono font-semibold tabular-nums text-[#3B2112]">
                  {h.score} / {h.total}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
