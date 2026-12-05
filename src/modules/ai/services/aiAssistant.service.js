import { generateGeminiContent } from "../providers/gemini.provider.js";
import { AIConversation } from "../models/ai-conversation.model.js";
import { sanitizeText } from "../utils/ai-validators.js";

export const chatWithAssistant = async ({
  userId,
  message,
  conversationId = null,
  messages = [],
}) => {
  const clean = sanitizeText(message || "");
  if (!clean) throw new Error("Message cannot be empty.");

  if (!userId) {
    const publicHistory = Array.isArray(messages) ? messages.slice(-10) : [];
    const input = publicHistory.length
      ? publicHistory.map((item) => ({
          role: item.role === "assistant" ? "model" : "user",
          parts: [{ text: sanitizeText(item.content || "") }],
        })).filter((item) => item.parts[0].text)
      : [{ role: "user", parts: [{ text: clean }] }];
    if (!input.length || input[input.length - 1].role !== "user") input.push({ role: "user", parts: [{ text: clean }] });
    const reply = await generateGeminiContent({
      feature: "assistant.chatbot",
      systemPrompt: "You are Chatty AI, a helpful public assistant. Do not claim access to a user's chats, account or private data.",
      input,
    });
    return { reply };
  }

  let conversation = null;
  if (conversationId) {
    conversation = await AIConversation.findOne({ _id: conversationId, userId });
  }

  if (!conversation) {
    conversation = new AIConversation({
      userId,
      title: clean.slice(0, 30) + (clean.length > 30 ? "..." : ""),
      messages: [],
    });
  }

  conversation.messages.push({
    role: "user",
    content: clean,
    timestamp: new Date(),
  });

  const chatHistory = conversation.messages.slice(-8).map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));

  const replyText = await generateGeminiContent({
    userId,
    feature: "assistant.chat",
    systemPrompt: "You are Chatty AI, an intelligent, helpful, and friendly real-time chat assistant.",
    input: chatHistory,
  });

  conversation.messages.push({
    role: "assistant",
    content: replyText,
    timestamp: new Date(),
  });

  await conversation.save();

  return {
    conversationId: conversation._id,
    reply: replyText,
    title: conversation.title,
    messagesCount: conversation.messages.length,
  };
};

export const getConversationHistory = async (userId, conversationId) => {
  if (conversationId) {
    return AIConversation.findOne({ _id: conversationId, userId });
  }
  return AIConversation.find({ userId }).sort({ updatedAt: -1 }).limit(10);
};

export const deleteConversation = async (userId, conversationId) => {
  return AIConversation.findOneAndDelete({ _id: conversationId, userId });
};
