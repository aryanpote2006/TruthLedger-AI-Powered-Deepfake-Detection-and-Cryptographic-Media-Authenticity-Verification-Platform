import React, { useState } from "react";
import { Bot, BookOpen, Send, X } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";

interface RagResponse {
  available: boolean;
  grounded?: boolean;
  generation_mode?: string;
  answer: string;
  citations: Array<{
    source_path: string;
    title: string;
    section: string;
    score: number;
  }>;
}

export function RagAssistantWidget() {
  const [open, setOpen] = useState(false);
  const [question, setQuestion] = useState("");
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<RagResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submitQuery = async (e: React.FormEvent) => {
    e.preventDefault();
    if (question.trim().length < 3) return;
    setLoading(true);
    setError(null);
    try {
      const resp = await api.post("/rag/query", { question: question.trim(), topK: 4 });
      setResult(resp.data);
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { answer?: string; error?: { message?: string } } } })
          ?.response?.data?.answer ||
        (err as { response?: { data?: { error?: { message?: string } } } })?.response?.data?.error
          ?.message ||
        "RAG Knowledge Assistant is currently unavailable.";
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed bottom-5 right-5 z-40">
      {!open ? (
        <Button
          onClick={() => setOpen(true)}
          className="rounded-full h-12 px-4 shadow-xl shadow-cyan-950/50"
        >
          <Bot className="h-5 w-5" />
          <span className="hidden sm:inline">Knowledge Assistant (RAG)</span>
        </Button>
      ) : (
        <div className="w-[360px] sm:w-[420px] rounded-xl border border-slate-700 bg-slate-900 shadow-2xl flex flex-col max-h-[540px]">
          <div className="flex items-center justify-between border-b border-slate-800 px-4 py-3">
            <div className="flex items-center gap-2">
              <BookOpen className="h-4 w-4 text-cyan-400" />
              <span className="font-semibold text-sm">TruthLedger RAG Assistant</span>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded p-1 text-slate-400 hover:bg-slate-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="p-4 flex-1 overflow-y-auto space-y-3 text-xs">
            <p className="text-slate-400">
              Ask about deepfake detection limits, SHA-256 verification, blockchain anchoring, digital forensics, or API endpoints.
            </p>
            {error && (
              <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-rose-200">
                {error}
              </div>
            )}
            {result && (
              <div className="space-y-3">
                <div className="flex items-center gap-2">
                  <Badge variant={result.grounded ? "success" : "warning"}>
                    {result.grounded ? "Grounded Retrieval" : "No Match"}
                  </Badge>
                  {result.generation_mode && (
                    <span className="text-[11px] text-slate-400">{result.generation_mode}</span>
                  )}
                </div>
                <div className="whitespace-pre-wrap rounded-lg border border-slate-800 bg-slate-950/70 p-3 text-slate-200 leading-relaxed">
                  {result.answer}
                </div>
                {result.citations && result.citations.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="font-semibold text-slate-300">Source References:</div>
                    {result.citations.map((c, idx) => (
                      <div
                        key={idx}
                        className="rounded border border-slate-800 bg-slate-950/40 px-2.5 py-1.5 flex justify-between gap-2"
                      >
                        <span className="truncate text-cyan-300">
                          {c.source_path} ({c.section})
                        </span>
                        <span className="text-slate-400 shrink-0">score {c.score}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <form onSubmit={submitQuery} className="border-t border-slate-800 p-3 flex gap-2">
            <Input
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder="Ask about TruthLedger..."
              disabled={loading}
            />
            <Button type="submit" size="sm" disabled={loading}>
              <Send className="h-4 w-4" />
            </Button>
          </form>
        </div>
      )}
    </div>
  );
}
