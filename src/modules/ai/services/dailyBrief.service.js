import Message from "../../messaging/models/message.model.js";
import GroupMessage from "../../groups/models/group-message.model.js";
import Group from "../../groups/models/group.model.js";
import Call from "../../calling/models/call.model.js";
import Notification from "../../notifications/models/notification.model.js";
import ContactRequest from "../../contacts/models/contact-request.model.js";
import GroupInvite from "../../groups/models/group-invite.model.js";
import AITask from "../models/ai-task.model.js";
import { generateGeminiContent } from "../providers/gemini.provider.js";

const MAX_MESSAGES = 200;
const clip = (value, max = 700) => String(value || "").slice(0, max);
const validateBrief = (value) => {
  const keys = ["keyTakeaways", "urgent", "actionItems", "missedCalls"];
  if (!value || typeof value.headline !== "string" || typeof value.isEmpty !== "boolean") return false;
  if (!keys.every((key) => Array.isArray(value[key]))) return false;
  return value.keyTakeaways.every((x) => typeof x === "string") &&
    value.urgent.every((x) => x && typeof x.from === "string" && typeof x.chat === "string" && typeof x.summary === "string") &&
    value.actionItems.every((x) => x && typeof x.task === "string" && typeof x.owner === "string" && (x.due === null || typeof x.due === "string")) &&
    value.missedCalls.every((x) => x && typeof x.from === "string" && typeof x.type === "string");
};

export const generateDailyBrief = async (userId) => {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const uid = userId;
  const groups = await Group.find({ "members.userId": uid, status: "active" }).select("_id name").lean();
  const groupIds = groups.map((g) => g._id);
  const [direct, groupUnread, mentionsReplies, directReplies, groupReplies, directUnreadCount, groupUnreadCount, calls, callNotifs, contacts, invites, tasks] = await Promise.all([
    Message.find({ receiverId: uid, createdAt: { $gte: since }, status: { $ne: "seen" }, isDeleted: { $ne: true }, deletedFor: { $ne: uid } }).sort({ createdAt: -1 }).limit(MAX_MESSAGES).populate("senderId", "fullName username").lean(),
    GroupMessage.find({ groupId: { $in: groupIds }, senderId: { $ne: uid }, createdAt: { $gte: since }, readBy: { $ne: uid }, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).limit(MAX_MESSAGES).populate("senderId", "fullName username").lean(),
    GroupMessage.find({ groupId: { $in: groupIds }, "mentions.userId": uid, senderId: { $ne: uid }, createdAt: { $gte: since }, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).limit(50).populate("senderId", "fullName username").lean(),
    Message.find({ receiverId: uid, replyTo: { $ne: null }, createdAt: { $gte: since }, isDeleted: { $ne: true }, deletedFor: { $ne: uid } }).sort({ createdAt: -1 }).limit(50).populate("senderId", "fullName username").populate({ path: "replyTo", select: "senderId", populate: { path: "senderId", select: "_id" } }).lean(),
    GroupMessage.find({ groupId: { $in: groupIds }, replyTo: { $ne: null }, senderId: { $ne: uid }, createdAt: { $gte: since }, isDeleted: { $ne: true } }).sort({ createdAt: -1 }).limit(50).populate("senderId", "fullName username").populate({ path: "replyTo", select: "senderId", populate: { path: "senderId", select: "_id" } }).lean(),
    Message.aggregate([{ $match: { receiverId: uid, createdAt: { $gte: since }, status: { $ne: "seen" }, isDeleted: { $ne: true }, deletedFor: { $ne: uid } } }, { $group: { _id: "$senderId", count: { $sum: 1 } } }]),
    GroupMessage.aggregate([{ $match: { groupId: { $in: groupIds }, senderId: { $ne: uid }, createdAt: { $gte: since }, readBy: { $ne: uid }, isDeleted: { $ne: true } } }, { $group: { _id: "$groupId", count: { $sum: 1 } } }]),
    Call.find({ receiverId: uid, startedAt: { $gte: since }, status: { $in: ["missed", "no-answer", "unanswered"] } }).sort({ startedAt: -1 }).limit(30).populate("callerId", "fullName username").lean(),
    Notification.find({ recipientId: uid, createdAt: { $gte: since }, type: { $in: ["call_missed_voice", "call_missed_video", "group_call_missed"] } }).sort({ createdAt: -1 }).limit(30).populate("senderId", "fullName username").lean(),
    ContactRequest.find({ recipientId: uid, status: "pending" }).sort({ createdAt: -1 }).limit(30).populate("senderId", "fullName username").lean(),
    GroupInvite.find({ inviteeId: uid, status: "pending", expiresAt: { $gt: new Date() } }).sort({ createdAt: -1 }).limit(30).populate("groupId", "name").populate("inviterId", "fullName username").lean(),
    AITask.find({ userId: uid, status: { $in: ["open", "pending", "in_progress"] } }).sort({ dueAt: 1, dueDate: 1, createdAt: -1 }).limit(50).lean(),
  ]);
  const directMentionNotifications = await Notification.find({ recipientId: uid, createdAt: { $gte: since }, type: "message_mention" }).sort({ createdAt: -1 }).limit(30).populate("senderId", "fullName username").lean();
  const groupNames = new Map(groups.map((g) => [String(g._id), g.name]));
  const parentIsUser = (message) => String(message.replyTo?.senderId?._id || message.replyTo?.senderId || "") === String(uid);
  const messagePayload = [...direct.map((m) => ({ from: m.senderId?.fullName || m.senderId?.username || "Unknown sender", chat: "Direct message", text: m.e2ee ? "[Encrypted message omitted]" : clip(m.text), kind: m.replyTo ? "reply" : "message", at: m.createdAt })), ...groupUnread.map((m) => ({ from: m.senderId?.fullName || m.senderId?.username || "Unknown sender", chat: groupNames.get(String(m.groupId)) || "Group", text: m.e2ee ? "[Encrypted message omitted]" : clip(m.text), kind: m.replyTo ? "reply" : "message", at: m.createdAt })), ...mentionsReplies.map((m) => ({ from: m.senderId?.fullName || m.senderId?.username || "Unknown sender", chat: groupNames.get(String(m.groupId)) || "Group", text: m.e2ee ? "[Encrypted message omitted]" : clip(m.text), kind: "mention", at: m.createdAt })), ...directReplies.filter(parentIsUser).map((m) => ({ from: m.senderId?.fullName || m.senderId?.username || "Unknown sender", chat: "Direct message", text: m.e2ee ? "[Encrypted message omitted]" : clip(m.text), kind: "reply", at: m.createdAt })), ...groupReplies.filter(parentIsUser).map((m) => ({ from: m.senderId?.fullName || m.senderId?.username || "Unknown sender", chat: groupNames.get(String(m.groupId)) || "Group", text: m.e2ee ? "[Encrypted message omitted]" : clip(m.text), kind: "reply", at: m.createdAt })), ...directMentionNotifications.map((n) => ({ from: n.senderId?.fullName || n.senderId?.username || "Unknown sender", chat: n.data?.chatName || n.data?.conversationName || "Direct message", text: clip(n.data?.messageText || n.body), kind: "mention", at: n.createdAt }))].sort((a, b) => new Date(b.at) - new Date(a.at)).slice(0, MAX_MESSAGES);
  const missedCalls = [...calls.map((c) => ({ from: c.callerId?.fullName || c.callerId?.username || "Unknown caller", type: c.type || "voice", at: c.startedAt })), ...callNotifs.map((n) => ({ from: n.senderId?.fullName || n.senderId?.username || "Unknown caller", type: n.type.includes("video") ? "video" : "voice", at: n.createdAt }))].slice(0, 30);
  const contactRequests = contacts.map((r) => ({ from: r.senderId?.fullName || r.senderId?.username || "Contact", note: clip(r.note, 200) }));
  const groupInvites = invites.map((i) => ({ from: i.inviterId?.fullName || i.inviterId?.username || "Member", group: i.groupId?.name || "Group" }));
  const actionItems = tasks.map((t) => ({ task: clip(t.title, 250), owner: t.assignee || "You", due: t.dueAt || t.dueDate ? new Date(t.dueAt || t.dueDate).toISOString() : null }));
  const meaningful = messagePayload.length || missedCalls.length || contactRequests.length || groupInvites.length || actionItems.length;
  if (!meaningful) return { headline: "You're all caught up.", keyTakeaways: [], urgent: [], actionItems: [], missedCalls: [], isEmpty: true, generatedAt: new Date().toISOString() };

  const senderNames = new Map([...direct, ...directReplies].map((m) => [String(m.senderId?._id || m.senderId), m.senderId?.fullName || m.senderId?.username || "Contact"]));
  const unreadByConversation = [
    ...directUnreadCount.map((entry) => ({ chat: senderNames.get(String(entry._id)) || "Direct message", count: entry.count })),
    ...groupUnreadCount.map((entry) => ({ chat: groupNames.get(String(entry._id)) || "Group", count: entry.count })),
  ];
  const data = { unreadByConversation, messages: messagePayload, missedCalls, contactRequests, groupInvites, actionItems };
  while (data.messages.length && JSON.stringify(data).length > 45000) data.messages.pop();
  const output = await generateGeminiContent({
    feature: "productivity.daily_brief",
    jsonMode: true,
    systemPrompt: 'Create a concise personal daily brief in the predominant language of the provided messages (English, Hindi, or Hinglish). Use ONLY supplied data. Do not invent people, dates, tasks, or counts. Return strict JSON: {"headline":string,"keyTakeaways":string[],"urgent":{"from":string,"chat":string,"summary":string}[],"actionItems":{"task":string,"owner":string,"due":string|null}[],"missedCalls":{"from":string,"type":string,"at":string}[],"isEmpty":boolean}. Preserve exact deadline meaning. Exclude omitted encrypted messages.',
    input: JSON.stringify(data),
  });
  let brief;
  try { brief = JSON.parse(output); } catch { throw new Error("AI provider returned invalid JSON for the daily brief."); }
  if (!validateBrief(brief)) throw new Error("AI provider returned an invalid daily brief structure.");
  return { ...brief, isEmpty: false, generatedAt: new Date().toISOString() };
};
