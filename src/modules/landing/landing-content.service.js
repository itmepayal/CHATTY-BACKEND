import LandingContent from "./landing-content.model.js";
import { recordAuditLog } from "../admin/audit/services/admin-audit.service.js";

const DEFAULT_CONTENT = {
  hero: { eyebrow: "A calmer way to stay connected", title: "Conversations that bring you closer.", description: "Chat, call, share and create with the people who matter.", primaryLabel: "Get started", primaryUrl: "/signup", secondaryLabel: "Explore features", secondaryUrl: "#features" },
  about: { description: "Chatty brings personal conversations, communities and helpful AI together in one place.", mission: "Make everyday communication feel thoughtful, secure and effortless.", vision: "A more connected world where people can focus on the conversation.", story: "Chatty was created to make staying close feel simple, whether you are catching up one-to-one or bringing a community together.", highlights: ["Real-time conversations", "Privacy-minded controls", "Helpful AI, built in"] },
  information: { name: "Chatty", tagline: "Talk freely. Stay close.", email: "itme.payalyadav@gmail.com", logoUrl: "" },
  features: [
    { id: "messaging", category: "Communication", title: "Real-time messaging", description: "Fast one-to-one and group conversations with delivery and read states.", imageUrl: "", enabled: true },
    { id: "ai", category: "AI", title: "Built-in AI assistant", description: "Get help with questions, ideas and everyday tasks inside Chatty.", imageUrl: "", enabled: true },
    { id: "privacy", category: "Privacy & Security", title: "Security and privacy controls", description: "Protect your account and choose how your activity appears to others.", imageUrl: "", enabled: true },
    { id: "communities", category: "Social & Communities", title: "Groups and communities", description: "Bring your people together around shared conversations.", imageUrl: "", enabled: true },
    { id: "customization", category: "Customization", title: "Themes that feel like you", description: "Personalize your experience with a range of visual themes.", imageUrl: "", enabled: true },
    { id: "media", category: "Media", title: "Share moments", description: "Exchange photos and media with the people in your chats.", imageUrl: "", enabled: true },
    { id: "administration", category: "Administration", title: "Tools for administrators", description: "Manage platform settings, safety and operations from one dashboard.", imageUrl: "", enabled: true },
  ],
  faq: [],
};

const cleanText = (value, max = 1200) => String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, max);
const safeUrl = (value) => {
  const url = cleanText(value, 1000);
  if (!url) return "";
  if ((url.startsWith("/") && !url.startsWith("//")) || url.startsWith("#")) return url;
  try { const parsed = new URL(url); return parsed.protocol === "https:" ? url : ""; } catch { return ""; }
};

export function validateLandingContent(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw Object.assign(new Error("Content must be an object."), { statusCode: 400 });
  if (!input.hero || !input.about || !input.information || !Array.isArray(input.features) || !Array.isArray(input.faq)) throw Object.assign(new Error("Hero, about, information, features and faq are required."), { statusCode: 400 });
  if (input.features.length > 60 || input.faq.length > 40 || (input.about.highlights || []).length > 20) throw Object.assign(new Error("Content exceeds allowed item limits."), { statusCode: 400 });
  const objText = (source, fields) => Object.fromEntries(fields.map(([key, limit]) => [key, cleanText(source[key], limit)]));
  return {
    hero: { ...objText(input.hero, [["eyebrow", 120], ["title", 180], ["description", 600], ["primaryLabel", 60], ["secondaryLabel", 60]]), primaryUrl: safeUrl(input.hero.primaryUrl), secondaryUrl: safeUrl(input.hero.secondaryUrl) },
    about: { ...objText(input.about, [["description", 2000], ["mission", 1200], ["vision", 1200], ["story", 3000]]), highlights: (input.about.highlights || []).map((v) => cleanText(v, 180)).filter(Boolean) },
    information: { ...objText(input.information, [["name", 100], ["tagline", 180], ["email", 254]]), logoUrl: safeUrl(input.information.logoUrl) },
    features: input.features.map((f, index) => ({ id: cleanText(f.id || `feature-${index + 1}`, 80).replace(/[^\w-]/g, ""), category: cleanText(f.category, 80), title: cleanText(f.title, 140), description: cleanText(f.description, 600), imageUrl: safeUrl(f.imageUrl), enabled: f.enabled !== false, order: index })),
    faq: input.faq.map((f) => ({ question: cleanText(f.question, 240), answer: cleanText(f.answer, 1200) })).filter((f) => f.question && f.answer),
  };
}

export const getPublishedLandingContent = async () => {
  const doc = await LandingContent.findOne({ key: "main" }).lean();
  return doc?.published || DEFAULT_CONTENT;
};
export const getAdminLandingContent = async () => {
  const doc = await LandingContent.findOne({ key: "main" }).lean();
  return { draft: doc?.draft || DEFAULT_CONTENT, published: doc?.published || null, publishedAt: doc?.publishedAt || null, updatedAt: doc?.updatedAt || null };
};
export const saveLandingDraft = async (content, req) => {
  const safe = validateLandingContent(content);
  const doc = await LandingContent.findOneAndUpdate({ key: "main" }, { $set: { draft: safe, updatedBy: req.user?._id } , $setOnInsert: { key: "main" } }, { new: true, upsert: true, runValidators: true });
  await recordAuditLog({ req, action: "landing.draft.updated", targetType: "landing_content", targetId: doc._id, description: "Landing page draft updated", metadata: { featureCount: safe.features.length } });
  return getAdminLandingContent();
};
export const publishLandingContent = async (req, publish) => {
  const doc = await LandingContent.findOne({ key: "main" });
  const draft = doc?.draft || DEFAULT_CONTENT;
  if (!doc) await LandingContent.create({ key: "main", draft: DEFAULT_CONTENT });
  await LandingContent.findOneAndUpdate({ key: "main" }, { $set: { published: publish ? draft : null, publishedAt: publish ? new Date() : null, updatedBy: req.user?._id } });
  await recordAuditLog({ req, action: publish ? "landing.published" : "landing.unpublished", targetType: "landing_content", targetId: doc?._id || "main", description: publish ? "Landing content published" : "Landing content unpublished" });
  return getAdminLandingContent();
};
