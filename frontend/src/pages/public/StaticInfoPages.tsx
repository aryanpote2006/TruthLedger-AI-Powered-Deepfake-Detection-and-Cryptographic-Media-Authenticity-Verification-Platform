import React, { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, Lock, Shield, Cpu, Layers, FileText } from "lucide-react";
import { api } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input, Textarea } from "@/components/ui/input";

export function AboutPage() {
  return (
    <div className="mx-auto max-w-5xl px-4 py-12 space-y-8">
      <div className="space-y-3">
        <h1 className="text-3xl font-bold text-white">About TruthLedger</h1>
        <p className="text-slate-300 leading-relaxed">
          TruthLedger is a full-stack digital media verification platform engineered to assist analysts, researchers,
          and forensic investigators in assessing whether digital images, videos, or audio recordings exhibit signs
          of synthetic manipulation while maintaining cryptographic chain-of-custody records.
        </p>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Why Three Independent Pillars?</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-slate-300 space-y-2">
            <p>AI models detect statistical artifacts left by synthetic generators, but every model has domain limits.</p>
            <p>SHA-256 cryptography verifies exact byte identity relative to a reference file, without judging original truth.</p>
            <p>Blockchain anchoring provides tamper-evident timestamps for registered digests, without certifying content honesty.</p>
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Epistemic Discipline</CardTitle>
          </CardHeader>
          <CardContent className="text-sm text-slate-300 space-y-2">
            <p>TruthLedger never prints &ldquo;100% Authentic&rdquo;.</p>
            <p>Silent audio, pure noise, zero-face videos, or borderline probabilities explicitly return UNCERTAIN or UNSUPPORTED statuses.</p>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

export function FeaturesPage() {
  const features = [
    { icon: Cpu, title: "Multi-Modal AI Detection", desc: "PyTorch ViT, VideoMAE, and Wav2Vec2 inference with GPU memory-aware lazy loading and CPU fallback." },
    { icon: Shield, title: "Digital Forensics", desc: "EXIF tags, container codecs, FFprobe stream metrics, magic-byte validation, and metadata consistency checks." },
    { icon: Lock, title: "SHA-256 Integrity Ledger", desc: "Streaming SHA-256 calculation for large media and byte-level modification detection." },
    { icon: Layers, title: "Blockchain Fingerprinting", desc: "Solidity 0.8.24 + OpenZeppelin smart contract verification on Hardhat and Polygon-compatible networks." },
    { icon: FileText, title: "PDF Forensic Reports", desc: "Downloadable PDF reports keeping AI, cryptographic, blockchain, and forensic findings cleanly separated." },
    { icon: CheckCircle2, title: "Practical AI Automation", desc: "n8n workflow alerts, authenticated MCP server tools, FAISS RAG documentation assistant, and restricted OpenClaw monitoring." },
  ];
  return (
    <div className="mx-auto max-w-6xl px-4 py-12 space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-white">Platform Capabilities</h1>
        <p className="text-slate-400 mt-2">Every module connects directly to live backend services, PostgreSQL, Redis/BullMQ, FastAPI, and Hardhat.</p>
      </div>
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
        {features.map((f) => {
          const Icon = f.icon;
          return (
            <Card key={f.title}>
              <CardHeader>
                <Icon className="h-7 w-7 text-cyan-400 mb-2" />
                <CardTitle>{f.title}</CardTitle>
              </CardHeader>
              <CardContent className="text-sm text-slate-300">{f.desc}</CardContent>
            </Card>
          );
        })}
      </div>
    </div>
  );
}

export function HowItWorksPage() {
  const steps = [
    ["1. Authenticated Upload & Signature Check", "Uploaded media goes through Express API gateway, private disk storage outside webroot, and binary magic-byte verification."],
    ["2. Streaming SHA-256 Fingerprinting", "A streaming SHA-256 digest is computed without altering original evidence bytes and saved to PostgreSQL."],
    ["3. Asynchronous BullMQ Processing", "Redis-backed BullMQ workers dispatch image, video, or audio jobs to the internal authenticated FastAPI AI service."],
    ["4. Lazy-Loaded CUDA / CPU Inference", "Only one heavy model loads onto GPU VRAM at a time. Forensics, uncertainty rules, and timestamped indicators are returned."],
    ["5. Optional On-Chain Anchoring & PDF Export", "Users can anchor the SHA-256 digest on Solidity smart contracts and download separated forensic PDF reports."],
  ];
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 space-y-6">
      <h1 className="text-3xl font-bold text-white">How TruthLedger Works</h1>
      <div className="space-y-4">
        {steps.map(([title, body]) => (
          <Card key={title}>
            <CardHeader>
              <CardTitle className="text-base text-cyan-300">{title}</CardTitle>
            </CardHeader>
            <CardContent className="text-sm text-slate-300">{body}</CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}

export function SecurityPrivacyPage() {
  return (
    <div className="mx-auto max-w-4xl px-4 py-12 space-y-6">
      <h1 className="text-3xl font-bold text-white">Security &amp; Privacy Architecture</h1>
      <Card>
        <CardHeader>
          <CardTitle>Defense-in-Depth Controls</CardTitle>
          <CardDescription>Built for forensic integrity and least-privilege access.</CardDescription>
        </CardHeader>
        <CardContent className="text-sm text-slate-300 space-y-2.5">
          <p>• Argon2id password hashing with per-user salted hashes and encrypted TOTP secrets (AES-256-GCM).</p>
          <p>• JWT access tokens paired with rotating SHA-256-hashed refresh tokens and reuse family revocation.</p>
          <p>• Strict server-side RBAC across USER, RESEARCHER, INVESTIGATOR, and ADMIN roles.</p>
          <p>• Private evidence storage isolated on D:\TruthLedgerData\storage—never served via public static routes.</p>
          <p>• Internal service authentication (X-Internal-API-Key) between Express, FastAPI AI, and RAG services.</p>
          <p>• Comprehensive audit logging and human-approval gates for automated administrative agents.</p>
        </CardContent>
      </Card>
    </div>
  );
}

const contactSchema = z.object({
  name: z.string().min(2),
  email: z.string().email(),
  subject: z.string().min(3),
  message: z.string().min(10),
});

export function ContactPage() {
  const [sent, setSent] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
  } = useForm<z.infer<typeof contactSchema>>({ resolver: zodResolver(contactSchema) });

  const onSubmit = async (values: z.infer<typeof contactSchema>) => {
    setErr(null);
    try {
      await api.post("/contact", values);
      setSent(true);
      reset();
    } catch {
      setErr("Failed to send inquiry. Please verify backend connectivity.");
    }
  };

  return (
    <div className="mx-auto max-w-xl px-4 py-12">
      <Card>
        <CardHeader>
          <CardTitle>Contact TruthLedger Security &amp; Support</CardTitle>
          <CardDescription>Messages are dispatched via SMTP (Mailpit in local development).</CardDescription>
        </CardHeader>
        <CardContent>
          {sent && (
            <div className="mb-4 rounded-lg border border-emerald-500/40 bg-emerald-500/10 p-3 text-sm text-emerald-300">
              Inquiry submitted successfully.
            </div>
          )}
          {err && (
            <div className="mb-4 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300">
              {err}
            </div>
          )}
          <form onSubmit={handleSubmit(onSubmit)} className="space-y-4">
            <div>
              <label className="text-xs text-slate-300">Name</label>
              <Input {...register("name")} placeholder="Your full name" />
              {errors.name && <p className="text-xs text-rose-400 mt-1">{errors.name.message}</p>}
            </div>
            <div>
              <label className="text-xs text-slate-300">Email</label>
              <Input {...register("email")} type="email" placeholder="you@organization.org" />
              {errors.email && <p className="text-xs text-rose-400 mt-1">{errors.email.message}</p>}
            </div>
            <div>
              <label className="text-xs text-slate-300">Subject</label>
              <Input {...register("subject")} placeholder="Forensic audit inquiry" />
              {errors.subject && <p className="text-xs text-rose-400 mt-1">{errors.subject.message}</p>}
            </div>
            <div>
              <label className="text-xs text-slate-300">Message</label>
              <Textarea {...register("message")} placeholder="Describe your verification request..." />
              {errors.message && <p className="text-xs text-rose-400 mt-1">{errors.message.message}</p>}
            </div>
            <Button type="submit" className="w-full" disabled={isSubmitting}>
              {isSubmitting ? "Sending..." : "Submit Inquiry"}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  );
}
