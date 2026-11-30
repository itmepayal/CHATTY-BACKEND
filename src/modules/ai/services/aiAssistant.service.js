import { generateGeminiContent } from "../providers/gemini.provider.js";
import { AIConversation } from "../models/ai-conversation.model.js";
import { geminiApiKey } from "../../../shared/constants/app.constants.js";
import { sanitizeText } from "../utils/ai-validators.js";

export const chatWithAssistant = async ({
  userId,
  message,
  conversationId = null,
}) => {
  const clean = sanitizeText(message || "");
  if (!clean) throw new Error("Message cannot be empty.");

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

  let replyText = "";
  if (geminiApiKey) {
    try {
      replyText = await generateGeminiContent({
        systemPrompt: "You are Chatty AI, an intelligent, helpful, and friendly real-time chat assistant.",
        input: chatHistory,
      });
    } catch (_e) {
      replyText = `Hello! I received your message: "${clean}". As Chatty AI, I'm here to assist you with messaging, tasks, translations, and summaries!`;
    }
  } else {
    replyText = `Hello! I received your message: "${clean}". Chatty AI local assistant is active and ready to help.`;
  }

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
