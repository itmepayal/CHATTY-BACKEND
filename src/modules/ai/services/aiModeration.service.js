import mongoose from "mongoose";
import { AIModerationReport } from "../models/ai-moderation-report.model.js";
import { emitAdminEvent } from "../../admin/socket/admin.socket.js";

const SPAM_PATTERNS = [
  /\b(earn money fast|work from home guaranteed|click here to claim|free cash now)\b/i,
  /\b(crypto doubling|free bitcoin|airdrop claim immediately)\b/i,
  /\b(congratulations you won|lottery winner claim now)\b/i,
];

const PHISHING_PATTERNS = [
  /\b(your account has been suspended|login immediately to verify|update password now)\b/i,
  /\b(enter seed phrase|private key verification|metamask recovery)\b/i,
];

const PRIVACY_LEAK_PATTERNS = [
  { type: "credit_card", reg: /\b(?:\d{4}[ -]?){3}\d{4}\b/ },
  {
    type: "api_key",
    reg: /\b(?:AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|sk-[a-zA-Z0-9]{20,}|api[_-]?key\s*[:=]\s*\S+)\b/i,
  },
  { type: "password_plaintext", reg: /\b(?:password|passwd|pwd)\s*[:=]\s*\S+/i },
];

export const checkSpam = async (text) => {
  const clean = text || "";
  const isSpam = SPAM_PATTERNS.some((p) => p.test(clean));
  return {
    isSpam,
    score: isSpam ? 0.92 : 0.05,
    category: isSpam ? "promotional_spam" : "clean",
  };
};

export const checkPhishing = async (text) => {
  const clean = text || "";
  const isPhishing = PHISHING_PATTERNS.some((p) => p.test(clean));
  return {
    isPhishing,
    score: isPhishing ? 0.95 : 0.02,
    warning: isPhishing
      ? "Warning: This message looks like an account phishing attempt."
      : null,
  };
};

export const scanPrivacyLeaks = async (text) => {
  const clean = text || "";
  const detected = [];

  for (const { type, reg } of PRIVACY_LEAK_PATTERNS) {
    if (reg.test(clean)) {
      detected.push(type);
    }
  }

  return {
    hasSensitiveData: detected.length > 0,
    leaksDetected: detected,
    advice:
      detected.length > 0
        ? "Avoid sending passwords, keys, or cards in chat."
        : "No secrets detected.",
  };
};

export const moderateContent = async ({ text, senderId, targetUserId }) => {
  const spam = await checkSpam(text);
  const phishing = await checkPhishing(text);
  const privacy = await scanPrivacyLeaks(text);

  const flagged = spam.isSpam || phishing.isPhishing;
  const category = phishing.isPhishing
    ? "phishing"
    : spam.isSpam
      ? "spam"
      : "clean";

  if (flagged && senderId && mongoose.connection.readyState === 1) {
    try {
      const matchedSignals = [
        ...(phishing.isPhishing ? ["phishing_pattern"] : []),
        ...(spam.isSpam ? ["promotional_spam_pattern"] : []),
        ...(privacy.leaksDetected || []).map((l) => `privacy_signal:${l}`),
      ];
      const severity = phishing.isPhishing
        ? "high"
        : privacy.hasSensitiveData
          ? "high"
          : "medium";
      const confidenceScore = phishing.isPhishing
        ? phishing.score
        : spam.score;

      // Prevent duplicate flooding for same reporter/target/category within 15m
      const recentFilter = {
        flaggedBy: senderId,
        category,
        status: "flagged",
        createdAt: { $gt: new Date(Date.now() - 15 * 60 * 1000) },
      };
      if (targetUserId) {
        recentFilter.targetUserId = targetUserId;
      }

      const duplicate = await AIModerationReport.exists(recentFilter);
      if (!duplicate) {
        // Zero-Knowledge E2EE Safeguard: never store unredacted user plaintext or credentials in DB logs
        const sanitizedSummary = `Flagged by AI Safety Guard (${matchedSignals.join(", ")}). Plaintext content withheld under E2EE zero-knowledge policy.`;
        const created = await AIModerationReport.create({
          flaggedBy: senderId,
          targetUserId: targetUserId || null,
          category,
          severity,
          confidenceScore,
          source: "ai_security_guard",
          provider: "internal",
          model: "rule-engine",
          matchedSignals,
          details: sanitizedSummary,
        });

        emitAdminEvent("admin:moderation", "admin:ai_report:created", {
          reportId: String(created._id),
          category: created.category,
          severity: created.severity,
          status: created.status,
          source: created.source,
          createdAt: created.createdAt,
        });
      }
    } catch {
      // Non-blocking safeguard so user moderation checks never crash
    }
  }

  return {
    safe: !flagged,
    category,
    spam,
    phishing,
    privacy,
  };
};
