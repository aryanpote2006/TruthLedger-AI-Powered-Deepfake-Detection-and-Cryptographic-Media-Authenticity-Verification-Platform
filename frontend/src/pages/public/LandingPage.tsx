import React from "react";
import { Link } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { motion } from "framer-motion";
import {
  AudioLines,
  Blocks,
  Cpu,
  FileSearch,
  Fingerprint,
  Image as ImageIcon,
  Lock,
  ShieldCheck,
  Video,
} from "lucide-react";
import { api } from "@/lib/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export function LandingPage() {
  const { data: health } = useQuery({
    queryKey: ["public-health"],
    queryFn: async () => (await api.get("/health")).data,
    retry: false,
  });

  return (
    <div className="relative overflow-hidden">
      <section className="mx-auto max-w-7xl px-4 py-16 sm:px-6 lg:py-24">
        <motion.div
          initial={{ opacity: 0, y: 16 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.45 }}
          className="max-w-3xl space-y-6"
        >
          <div className="flex flex-wrap items-center gap-2">
            <Badge>AI + SHA-256 + Blockchain</Badge>
            {health?.status === "ok" && (
              <Badge variant="success">Live API Connected</Badge>
            )}
          </div>
          <h1 className="text-4xl font-extrabold tracking-tight text-white sm:text-6xl">
            Verify What&apos;s Real.{" "}
            <span className="text-cyan-400">Protect What&apos;s Authentic.</span>
          </h1>
          <p className="text-lg text-slate-300 leading-relaxed">
            TruthLedger combines multi-modal PyTorch deepfake detection, streaming SHA-256 cryptographic
            fingerprinting, digital metadata forensics, and tamper-evident Solidity blockchain records into one
            transparent verification platform.
          </p>
          <div className="flex flex-wrap gap-3 pt-2">
            <Button asChild size="lg">
              <Link to="/register">Launch Verification Workspace</Link>
            </Button>
            <Button asChild variant="outline" size="lg">
              <Link to="/how-it-works">How Verification Works</Link>
            </Button>
          </div>
          <p className="text-xs text-slate-400 border-l-2 border-cyan-500/50 pl-3">
            Epistemic Guarantee: TruthLedger separates probabilistic AI manipulation signals from cryptographic
            byte-identity and on-chain timestamps. No system can declare media &ldquo;100% Authentic&rdquo; on AI output alone.
          </p>
        </motion.div>
      </section>

      <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
        <div className="grid gap-6 md:grid-cols-3">
          <Card>
            <CardHeader>
              <Cpu className="h-8 w-8 text-cyan-400 mb-2" />
              <CardTitle>1. Probabilistic AI Detection</CardTitle>
              <CardDescription>
                Pretrained ViT (Images), VideoMAE (Video), and Wav2Vec2 (Audio) with explicit uncertainty thresholds.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-sm text-slate-300 space-y-1.5">
              <div className="flex items-center gap-2"><ImageIcon className="h-4 w-4 text-cyan-400" /> ViT spatial artifact inspection</div>
              <div className="flex items-center gap-2"><Video className="h-4 w-4 text-cyan-400" /> Multi-window VideoMAE temporal clips</div>
              <div className="flex items-center gap-2"><AudioLines className="h-4 w-4 text-cyan-400" /> Silence &amp; noise guarded speech analysis</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <Fingerprint className="h-8 w-8 text-emerald-400 mb-2" />
              <CardTitle>2. SHA-256 Cryptography</CardTitle>
              <CardDescription>
                Streaming SHA-256 digest computation detects single-bit alterations across evidence files.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-sm text-slate-300 space-y-1.5">
              <div className="flex items-center gap-2"><FileSearch className="h-4 w-4 text-emerald-400" /> Magic-byte header verification</div>
              <div className="flex items-center gap-2"><Lock className="h-4 w-4 text-emerald-400" /> Private out-of-webroot evidence vault</div>
              <div className="flex items-center gap-2"><ShieldCheck className="h-4 w-4 text-emerald-400" /> Immutable hash comparison ledger</div>
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <Blocks className="h-8 w-8 text-amber-400 mb-2" />
              <CardTitle>3. Blockchain Registry</CardTitle>
              <CardDescription>
                Solidity 0.8.24 + OpenZeppelin smart contract anchors SHA-256 fingerprints with mined receipts.
              </CardDescription>
            </CardHeader>
            <CardContent className="text-sm text-slate-300 space-y-1.5">
              <div>• Local Hardhat network &amp; Polygon ready</div>
              <div>• Real transaction hash &amp; block timestamps</div>
              <div>• Automatic mismatch detection vs DB</div>
            </CardContent>
          </Card>
        </div>
      </section>
    </div>
  );
}
