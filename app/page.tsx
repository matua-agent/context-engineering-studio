"use client";

import { useState, useRef, useCallback } from "react";

type Strategy =
  | "baseline"
  | "persona"
  | "grounding"
  | "fewshot"
  | "constraints"
  | "fullstack";

interface PanelState {
  text: string;
  ttft: number | null;
  tokens: number;
  done: boolean;
  error: string | null;
  streaming: boolean;
}

const STRATEGIES: {
  id: Strategy;
  name: string;
  subtitle: string;
  color: string;
  badgeColor: string;
  icon: string;
}[] = [
  {
    id: "baseline",
    name: "Baseline",
    subtitle: "Raw prompt, no engineering",
    color: "border-gray-600",
    badgeColor: "bg-gray-700 text-gray-300",
    icon: "○",
  },
  {
    id: "persona",
    name: "Role + Persona",
    subtitle: "Expert identity injection",
    color: "border-blue-500",
    badgeColor: "bg-blue-900 text-blue-300",
    icon: "◈",
  },
  {
    id: "grounding",
    name: "Grounding",
    subtitle: "Inject facts & context",
    color: "border-emerald-500",
    badgeColor: "bg-emerald-900 text-emerald-300",
    icon: "◉",
  },
  {
    id: "fewshot",
    name: "Few-Shot",
    subtitle: "Format examples first",
    color: "border-amber-500",
    badgeColor: "bg-amber-900 text-amber-300",
    icon: "◎",
  },
  {
    id: "constraints",
    name: "Constraints",
    subtitle: "Explicit rules & guardrails",
    color: "border-rose-500",
    badgeColor: "bg-rose-900 text-rose-300",
    icon: "◆",
  },
  {
    id: "fullstack",
    name: "Full Stack",
    subtitle: "All strategies combined",
    color: "border-purple-500",
    badgeColor: "bg-purple-900 text-purple-300",
    icon: "★",
  },
];

const DEFAULT_TASK = "Explain how transformer attention works";

function makeEmptyPanels(): Record<Strategy, PanelState> {
  return Object.fromEntries(
    STRATEGIES.map((s) => [
      s.id,
      { text: "", ttft: null, tokens: 0, done: false, error: null, streaming: false },
    ])
  ) as Record<Strategy, PanelState>;
}

function renderMarkdown(text: string): string {
  return text
    .replace(/^### (.+)$/gm, '<h3 class="text-sm font-bold text-slate-200 mt-3 mb-1">$1</h3>')
    .replace(/^## (.+)$/gm, '<h2 class="text-base font-bold text-white mt-4 mb-1">$1</h2>')
    .replace(/^# (.+)$/gm, '<h1 class="text-lg font-bold text-white mt-4 mb-2">$1</h1>')
    .replace(/\*\*(.+?)\*\*/g, '<strong class="text-white font-semibold">$1</strong>')
    .replace(/\*(.+?)\*/g, '<em class="text-slate-300 italic">$1</em>')
    .replace(/`(.+?)`/g, '<code class="bg-slate-800 text-emerald-300 px-1 rounded text-xs font-mono">$1</code>')
    .replace(/^- (.+)$/gm, '<li class="text-slate-300 ml-3 list-disc list-inside text-xs">$1</li>')
    .replace(/\n\n/g, '<br/><br/>')
    .replace(/\n/g, '<br/>');
}

export default function Home() {
  const [task, setTask] = useState(DEFAULT_TASK);
  const [panels, setPanels] = useState<Record<Strategy, PanelState>>(makeEmptyPanels());
  const [running, setRunning] = useState(false);
  const [bestStrategy, setBestStrategy] = useState<Strategy | null>(null);
  const abortRefs = useRef<Record<Strategy, AbortController>>({} as Record<Strategy, AbortController>);

  const updatePanel = useCallback(
    (id: Strategy, update: Partial<PanelState>) => {
      setPanels((prev) => ({
        ...prev,
        [id]: { ...prev[id], ...update },
      }));
    },
    []
  );

  const streamStrategy = useCallback(
    async (strategy: Strategy, taskText: string, abortController: AbortController) => {
      updatePanel(strategy, { streaming: true, text: "", error: null, done: false, ttft: null, tokens: 0 });

      try {
        const res = await fetch("/api/stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task: taskText, strategy }),
          signal: abortController.signal,
        });

        const reader = res.body!.getReader();
        const decoder = new TextDecoder();
        let buffer = "";

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;

          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() ?? "";

          for (const line of lines) {
            if (!line.startsWith("data: ")) continue;
            const data = line.slice(6).trim();

            let parsed: { type: string; text?: string; tokens?: number; ttft?: number; message?: string };
            try {
              parsed = JSON.parse(data);
            } catch {
              continue;
            }

            if (parsed.type === "text") {
              setPanels((prev) => ({
                ...prev,
                [strategy]: {
                  ...prev[strategy],
                  text: prev[strategy].text + (parsed.text ?? ""),
                },
              }));
            } else if (parsed.type === "done") {
              updatePanel(strategy, {
                done: true,
                streaming: false,
                tokens: parsed.tokens ?? 0,
                ttft: parsed.ttft ?? null,
              });
            } else if (parsed.type === "error") {
              updatePanel(strategy, {
                error: parsed.message ?? "Unknown error",
                done: true,
                streaming: false,
              });
            }
          }
        }
      } catch (err) {
        if ((err as Error).name !== "AbortError") {
          updatePanel(strategy, {
            error: (err as Error).message,
            done: true,
            streaming: false,
          });
        }
      }
    },
    [updatePanel]
  );

  const pickBest = useCallback((results: Record<Strategy, PanelState>) => {
    // Fullstack almost always wins; fallback to longest non-error response
    if (!results.fullstack.error && results.fullstack.text.length > 50) {
      return "fullstack" as Strategy;
    }
    let best: Strategy = "baseline";
    let bestLen = 0;
    for (const s of STRATEGIES) {
      const p = results[s.id];
      if (!p.error && p.text.length > bestLen) {
        bestLen = p.text.length;
        best = s.id;
      }
    }
    return best;
  }, []);

  const runAll = useCallback(async () => {
    if (!task.trim()) return;

    // Cancel any existing streams
    Object.values(abortRefs.current).forEach((c) => c.abort());

    setRunning(true);
    setBestStrategy(null);
    setPanels(makeEmptyPanels());

    const controllers: Record<Strategy, AbortController> = {} as Record<Strategy, AbortController>;
    for (const s of STRATEGIES) {
      controllers[s.id] = new AbortController();
    }
    abortRefs.current = controllers;

    const promises = STRATEGIES.map((s) =>
      streamStrategy(s.id, task.trim(), controllers[s.id])
    );

    await Promise.allSettled(promises);

    // Grab final state to pick best
    setPanels((prev) => {
      setBestStrategy(pickBest(prev));
      return prev;
    });

    setRunning(false);
  }, [task, streamStrategy, pickBest]);

  const allDone = Object.values(panels).every((p) => p.done);
  const anyStarted = Object.values(panels).some((p) => p.text || p.streaming || p.done);

  return (
    <div className="min-h-screen" style={{ background: "#0a0a0f" }}>
      {/* Header */}
      <div className="border-b border-slate-800 px-6 py-5">
        <div className="max-w-7xl mx-auto">
          <div className="flex items-center gap-3 mb-1">
            <span className="text-2xl">⚗️</span>
            <h1 className="text-2xl font-bold text-white tracking-tight">
              Context Engineering Studio
            </h1>
            <span className="text-xs px-2 py-0.5 rounded-full bg-purple-900 text-purple-300 font-medium border border-purple-700">
              2026
            </span>
          </div>
          <p className="text-slate-400 text-sm ml-9">
            See how context shapes AI responses — 6 strategies, live streaming in parallel
          </p>
        </div>
      </div>

      {/* Input Section */}
      <div className="px-6 py-5 border-b border-slate-800">
        <div className="max-w-7xl mx-auto">
          <div className="flex gap-3 items-start">
            <div className="flex-1">
              <textarea
                value={task}
                onChange={(e) => setTask(e.target.value)}
                placeholder="Enter any task or question..."
                rows={2}
                className="w-full px-4 py-3 rounded-lg text-sm text-slate-100 placeholder-slate-500 resize-none focus:outline-none focus:ring-2 focus:ring-purple-500"
                style={{ background: "#1a1a2e", border: "1px solid #334155" }}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    runAll();
                  }
                }}
              />
              <p className="text-xs text-slate-600 mt-1">⌘↵ to run</p>
            </div>
            <button
              onClick={runAll}
              disabled={running || !task.trim()}
              className="px-6 py-3 rounded-lg font-semibold text-sm transition-all duration-200 disabled:opacity-40 disabled:cursor-not-allowed"
              style={{
                background: running ? "#581c87" : "linear-gradient(135deg, #7c3aed, #9333ea)",
                color: "white",
                border: "none",
                whiteSpace: "nowrap",
              }}
            >
              {running ? (
                <span className="flex items-center gap-2">
                  <span className="w-3 h-3 rounded-full border-2 border-purple-300 border-t-transparent animate-spin inline-block" />
                  Running…
                </span>
              ) : (
                "⚡ Run All Strategies"
              )}
            </button>
          </div>

          {/* Strategy legend */}
          <div className="flex flex-wrap gap-2 mt-3">
            {STRATEGIES.map((s) => (
              <span
                key={s.id}
                className={`text-xs px-2 py-0.5 rounded-full font-medium ${s.badgeColor}`}
              >
                {s.icon} {s.name}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Best Strategy Banner */}
      {bestStrategy && allDone && (
        <div className="px-6 pt-4">
          <div className="max-w-7xl mx-auto">
            <div
              className="flex items-center gap-3 px-4 py-3 rounded-lg border"
              style={{
                background: "linear-gradient(135deg, #1e1b4b, #2e1065)",
                borderColor: "#7c3aed",
              }}
            >
              <span className="text-xl">🏆</span>
              <div>
                <span className="text-white font-semibold text-sm">Best Strategy: </span>
                <span className="text-purple-300 font-bold">
                  {STRATEGIES.find((s) => s.id === bestStrategy)?.name}
                </span>
                <span className="text-slate-400 text-xs ml-2">
                  — {STRATEGIES.find((s) => s.id === bestStrategy)?.subtitle}
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Panels Grid */}
      <div className="px-6 py-4">
        <div className="max-w-7xl mx-auto grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {STRATEGIES.map((s) => {
            const panel = panels[s.id];
            const isBest = bestStrategy === s.id && allDone;

            return (
              <div
                key={s.id}
                className={`rounded-xl border-2 flex flex-col transition-all duration-300 ${
                  isBest ? "border-purple-500 shadow-lg shadow-purple-900/30" : s.color
                }`}
                style={{
                  background: "#111827",
                  minHeight: "320px",
                }}
              >
                {/* Panel Header */}
                <div
                  className="px-4 py-3 border-b flex items-center justify-between"
                  style={{ borderColor: "#1f2937" }}
                >
                  <div className="flex items-center gap-2">
                    <span className="text-lg">{s.icon}</span>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-white text-sm">{s.name}</span>
                        {isBest && (
                          <span className="text-xs px-1.5 py-0.5 rounded-full bg-purple-800 text-purple-200 font-bold">
                            BEST
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-slate-500">{s.subtitle}</div>
                    </div>
                  </div>
                  {panel.streaming && (
                    <div className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
                  )}
                </div>

                {/* Panel Content */}
                <div
                  className="flex-1 px-4 py-3 overflow-y-auto text-xs leading-relaxed"
                  style={{ maxHeight: "260px" }}
                >
                  {!anyStarted && (
                    <div className="h-full flex items-center justify-center text-slate-600 text-xs text-center">
                      <div>
                        <div className="text-2xl mb-2 opacity-30">{s.icon}</div>
                        <div>Click &quot;Run All Strategies&quot; to start</div>
                      </div>
                    </div>
                  )}

                  {panel.error && (
                    <div className="text-rose-400 text-xs">
                      ⚠️ {panel.error}
                    </div>
                  )}

                  {panel.text && (
                    <div
                      className={`text-slate-300 text-xs leading-relaxed ${panel.streaming ? "streaming-cursor" : ""}`}
                      dangerouslySetInnerHTML={{ __html: renderMarkdown(panel.text) }}
                    />
                  )}

                  {panel.streaming && !panel.text && (
                    <div className="text-slate-500 text-xs animate-pulse">
                      Waiting for first token…
                    </div>
                  )}
                </div>

                {/* Panel Footer */}
                <div
                  className="px-4 py-2 border-t flex items-center gap-3"
                  style={{ borderColor: "#1f2937" }}
                >
                  {panel.ttft !== null ? (
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-400">
                      TTFT {panel.ttft}ms
                    </span>
                  ) : (
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-900 text-slate-600">
                      TTFT —
                    </span>
                  )}

                  {panel.tokens > 0 ? (
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-400">
                      {panel.tokens} tokens
                    </span>
                  ) : (
                    <span className="text-xs px-2 py-0.5 rounded bg-slate-900 text-slate-600">
                      — tokens
                    </span>
                  )}

                  {panel.done && !panel.error && (
                    <span className="text-xs text-emerald-500 ml-auto">✓ done</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Footer */}
      <div className="px-6 py-6 text-center">
        <p className="text-xs text-slate-700">
          Context Engineering Studio · Built with Next.js + Anthropic claude-haiku-4-5 ·{" "}
          <a
            href="https://github.com/matua-agent/context-engineering-studio"
            className="text-slate-600 hover:text-slate-400 transition-colors"
            target="_blank"
            rel="noopener noreferrer"
          >
            matua-agent/context-engineering-studio
          </a>
        </p>
      </div>
    </div>
  );
}
