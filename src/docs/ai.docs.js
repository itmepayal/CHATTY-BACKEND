/**
 * @openapi
 * components:
 *   responses:
 *     AiBadGateway:
 *       description: AI service returned an invalid, empty or failed response
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *     AiUnavailable:
 *       description: AI is busy or unreachable. Try again in a few seconds.
 *       content:
 *         application/json:
 *           schema:
 *             $ref: '#/components/schemas/ErrorResponse'
 *   schemas:
 *     AiText:
 *       type: string
 *       minLength: 1
 *       maxLength: 2000
 *     ChatbotMessage:
 *       type: object
 *       required: [role, content]
 *       description: One chat turn. The last item in the array must be from the user.
 *       properties:
 *         role:
 *           type: string
 *           enum: [user, assistant]
 *           example: user
 *         content:
 *           type: string
 *           example: How do I create a group?
 *
 * /ai/chatbot:
 *   post:
 *     tags: [AI]
 *     summary: Chat with the Chatty help bot
 *     description: >
 *       Public endpoint (no login needed). Limited to 10 requests per minute per IP.
 *       Send the conversation so far; the last message must be from the user.
 *     security: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [messages]
 *             properties:
 *               messages:
 *                 type: array
 *                 minItems: 1
 *                 items:
 *                   $ref: '#/components/schemas/ChatbotMessage'
 *           example:
 *             messages:
 *               - role: user
 *                 content: How do I create a group?
 *     responses:
 *       200:
 *         description: Reply generated successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         reply:
 *                           type: string
 *                           example: Open the Groups tab, tap New Group, pick members and give it a name.
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       502:
 *         $ref: '#/components/responses/AiBadGateway'
 *       503:
 *         $ref: '#/components/responses/AiUnavailable'
 *
 * /ai/correct:
 *   post:
 *     tags: [AI]
 *     summary: Correct English grammar, spelling and punctuation
 *     description: Requires login. Limited to 20 requests per minute per user. Text is max 2000 characters.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text:
 *                 $ref: '#/components/schemas/AiText'
 *           example:
 *             text: i has went to market yesterday
 *     responses:
 *       200:
 *         description: English corrected successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         original:
 *                           type: string
 *                           example: i has went to market yesterday
 *                         corrected:
 *                           type: string
 *                           example: I went to the market yesterday.
 *                         changes:
 *                           type: array
 *                           items: { type: string }
 *                           example:
 *                             - Changed "i has went" to "I went"
 *                             - Added "the" before "market"
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       502:
 *         $ref: '#/components/responses/AiBadGateway'
 *       503:
 *         $ref: '#/components/responses/AiUnavailable'
 *
 * /ai/rewrite:
 *   post:
 *     tags: [AI]
 *     summary: Rewrite text in a chosen tone
 *     description: Requires login. Limited to 20 requests per minute per user. Text is max 2000 characters.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text, tone]
 *             properties:
 *               text:
 *                 $ref: '#/components/schemas/AiText'
 *               tone:
 *                 type: string
 *                 enum: [formal, casual, friendly, professional, persuasive]
 *           example:
 *             text: send me the file fast
 *             tone: professional
 *     responses:
 *       200:
 *         description: Text rewritten successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         original: { type: string }
 *                         tone: { type: string, example: professional }
 *                         rewritten:
 *                           type: string
 *                           example: Could you please send me the file at your earliest convenience?
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       502:
 *         $ref: '#/components/responses/AiBadGateway'
 *       503:
 *         $ref: '#/components/responses/AiUnavailable'
 *
 * /ai/hinglish:
 *   post:
 *     tags: [AI]
 *     summary: Translate Hinglish to English
 *     description: Requires login. Limited to 20 requests per minute per user. Text is max 2000 characters.
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text:
 *                 $ref: '#/components/schemas/AiText'
 *           example:
 *             text: Mujhe kal meeting mein late ho gaya
 *     responses:
 *       200:
 *         description: Hinglish translated successfully
 *         content:
 *           application/json:
 *             schema:
 *               allOf:
 *                 - $ref: '#/components/schemas/ApiResponse'
 *                 - type: object
 *                   properties:
 *                     data:
 *                       type: object
 *                       properties:
 *                         original: { type: string }
 *                         translated:
 *                           type: string
 *                           example: I was late to the meeting yesterday.
 *       400:
 *         $ref: '#/components/responses/BadRequest'
 *       401:
 *         $ref: '#/components/responses/Unauthorized'
 *       429:
 *         $ref: '#/components/responses/TooManyRequests'
 *       502:
 *         $ref: '#/components/responses/AiBadGateway'
 *       503:
 *         $ref: '#/components/responses/AiUnavailable'
 *
 * /ai/history:
 *   get:
 *     tags: [AI]
 *     operationId: getAiHistory
 *     summary: Get AI assistant conversation history
 *     parameters:
 *       - in: query
 *         name: conversationId
 *         schema: { type: string }
 *     responses:
 *       200: { description: AI conversation history retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/history/{id}:
 *   delete:
 *     tags: [AI]
 *     operationId: deleteAiHistory
 *     summary: Delete an AI assistant conversation
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: AI conversation deleted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/usage:
 *   get:
 *     tags: [AI]
 *     operationId: getAiUsage
 *     summary: Get current user's AI token usage and quota status
 *     responses:
 *       200: { description: Usage retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/personalization/preferences:
 *   get:
 *     tags: [AI]
 *     operationId: getAiPreferences
 *     summary: Get AI personalization preferences
 *     responses:
 *       200: { description: AI Preferences retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   patch:
 *     tags: [AI]
 *     operationId: updateAiPreferences
 *     summary: Update AI personalization preferences
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               preferredStyle: { type: string }
 *               defaultLanguage: { type: string }
 *               customPersona: { type: string }
 *               optOutPersonalization: { type: boolean }
 *     responses:
 *       200: { description: AI Preferences updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/personalization/insights:
 *   get:
 *     tags: [AI]
 *     operationId: getAiInsights
 *     summary: Get AI chat insights
 *     responses:
 *       200: { description: Chat insights generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/personalization/memory:
 *   delete:
 *     tags: [AI]
 *     operationId: clearAiConversationMemory
 *     summary: Clear AI assistant conversation history
 *     responses:
 *       200: { description: AI conversation memory cleared }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/memory:
 *   get:
 *     tags: [AI]
 *     operationId: getAiMemoryData
 *     summary: Get AI memory settings, stored memory items, and conversation summaries
 *     responses:
 *       200: { description: AI memory data retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *   delete:
 *     tags: [AI]
 *     operationId: purgeAiMemory
 *     summary: Permanently purge selected AI data categories
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [confirmation]
 *             properties:
 *               confirmation: { type: string, enum: [DELETE] }
 *               history: { type: boolean, default: true }
 *               memory: { type: boolean, default: true }
 *               embeddings: { type: boolean, default: true }
 *               tasksReminders: { type: boolean, default: false }
 *     responses:
 *       200: { description: Selected AI data permanently deleted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/memory/settings:
 *   patch:
 *     tags: [AI]
 *     operationId: updateAiMemorySettings
 *     summary: Enable or disable AI memory
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [memoryEnabled]
 *             properties:
 *               memoryEnabled: { type: boolean }
 *     responses:
 *       200: { description: AI memory setting saved }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/memory/export:
 *   get:
 *     tags: [AI]
 *     operationId: exportAiData
 *     summary: Export user's AI preferences, conversations, memories, tasks, reminders, and usage ledger
 *     responses:
 *       200: { description: AI data exported }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/memory/items:
 *   post:
 *     tags: [AI]
 *     operationId: createAiMemoryItem
 *     summary: Save a custom AI memory item
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [key, value]
 *             properties:
 *               key: { type: string, minLength: 1, maxLength: 100 }
 *               value: { type: string, minLength: 1, maxLength: 500 }
 *     responses:
 *       201: { description: AI memory item saved }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       403: { $ref: '#/components/responses/Forbidden' }
 *
 * /ai/memory/items/{id}:
 *   delete:
 *     tags: [AI]
 *     operationId: deleteAiMemoryItem
 *     summary: Delete an AI memory item
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     responses:
 *       200: { description: AI memory item deleted }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       404: { $ref: '#/components/responses/NotFound' }
 *
 * /ai/chat:
 *   post:
 *     tags: [AI]
 *     operationId: aiAssistantChat
 *     summary: Chat with the authenticated AI assistant
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [message]
 *             properties:
 *               message: { type: string }
 *               conversationId: { type: string }
 *     responses:
 *       200: { description: Assistant responded successfully }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *       429: { $ref: '#/components/responses/TooManyRequests' }
 *
 * /ai/smart-reply:
 *   post:
 *     tags: [AI]
 *     operationId: aiSmartReply
 *     summary: Generate smart reply suggestions
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               messages: { type: array, items: { type: object } }
 *               lastMessage: { type: string }
 *     responses:
 *       200: { description: Smart replies generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/compose:
 *   post:
 *     tags: [AI]
 *     operationId: aiComposeMessage
 *     summary: Compose a message from intent, tone, length, and format
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [intent]
 *             properties:
 *               intent: { type: string }
 *               tone: { type: string, default: professional }
 *               length: { type: string, default: medium }
 *               format: { type: string, default: chat }
 *     responses:
 *       200: { description: Message composed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/email:
 *   post:
 *     tags: [AI]
 *     operationId: aiGenerateEmail
 *     summary: Generate an executive email from key points
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               recipient: { type: string, default: Team }
 *               subject: { type: string, default: Update }
 *               points: { type: array, items: { type: string } }
 *               tone: { type: string, default: formal }
 *     responses:
 *       200: { description: Email generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/translate:
 *   post:
 *     tags: [AI]
 *     operationId: aiTranslateMessage
 *     summary: Translate a message into a target language
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *               targetLanguage: { type: string, default: en }
 *     responses:
 *       200: { description: Message translated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/language/detect:
 *   post:
 *     tags: [AI]
 *     operationId: aiDetectLanguage
 *     summary: Detect language of supplied text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Language detected }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/summarize:
 *   post:
 *     tags: [AI]
 *     operationId: aiSummarizeMessage
 *     summary: Summarize a single message or text block
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Message summarized }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/conversation/summarize:
 *   post:
 *     tags: [AI]
 *     operationId: aiSummarizeConversation
 *     summary: Summarize a conversation transcript
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               messages: { type: array, items: { type: object } }
 *               title: { type: string, default: Conversation }
 *     responses:
 *       200: { description: Conversation summarized }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/conversation/digest:
 *   post:
 *     tags: [AI]
 *     operationId: aiSummarizeThreadDigest
 *     summary: Extract problem, decisions, and action items from thread text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string, minLength: 20, maxLength: 2000 }
 *     responses:
 *       200: { description: Thread digest generated }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/sentiment:
 *   post:
 *     tags: [AI]
 *     operationId: aiSentiment
 *     summary: Analyze sentiment of text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Sentiment analyzed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/group/summarize:
 *   post:
 *     tags: [AI]
 *     operationId: aiGroupSummarize
 *     summary: Summarize group chat messages
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               messages: { type: array, items: { type: object } }
 *               groupName: { type: string, default: Group Chat }
 *     responses:
 *       200: { description: Group summarized }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/community/assistant:
 *   post:
 *     tags: [AI]
 *     operationId: aiCommunityAssistant
 *     summary: Query community assistant
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               query: { type: string }
 *               message: { type: string }
 *     responses:
 *       200: { description: Community assistant responded }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/group/announcement:
 *   post:
 *     tags: [AI]
 *     operationId: aiGroupAnnouncement
 *     summary: Generate a formatted group announcement
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               topic: { type: string }
 *               points: { type: array, items: { type: string } }
 *     responses:
 *       200: { description: Announcement generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/group/topics:
 *   get:
 *     tags: [AI]
 *     operationId: aiGroupTopics
 *     summary: Get suggested group discussion topics
 *     responses:
 *       200: { description: Discussion topics suggested }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/voice/transcribe:
 *   post:
 *     tags: [AI]
 *     operationId: aiTranscribeAudio
 *     summary: Transcribe audio to text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               audioUrl: { type: string }
 *               mimeType: { type: string, default: audio/webm }
 *     responses:
 *       200: { description: Audio transcribed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/voice/speech:
 *   post:
 *     tags: [AI]
 *     operationId: aiSynthesizeSpeech
 *     summary: Synthesize speech from text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *               voice: { type: string, default: Asteria }
 *               speed: { type: number, default: 1.0 }
 *     responses:
 *       200: { description: Speech synthesized }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/voice/summarize:
 *   post:
 *     tags: [AI]
 *     operationId: aiSummarizeVoiceNote
 *     summary: Summarize a voice note transcript
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               transcript: { type: string, minLength: 20 }
 *               text: { type: string, minLength: 20 }
 *     responses:
 *       200: { description: Voice note summarized }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/productivity/tasks/extract:
 *   post:
 *     tags: [AI]
 *     operationId: aiExtractTasks
 *     summary: Extract actionable tasks from text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string, minLength: 15, maxLength: 2000 }
 *               timezone: { type: string, default: Asia/Calcutta }
 *               currentDateTime: { type: string, format: date-time }
 *     responses:
 *       200: { description: Tasks extracted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/extract-tasks:
 *   post:
 *     tags: [AI]
 *     operationId: aiExtractTasksAlias
 *     summary: Extract actionable tasks from text (alias)
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string, minLength: 15, maxLength: 2000 }
 *               timezone: { type: string, default: Asia/Calcutta }
 *               currentDateTime: { type: string, format: date-time }
 *     responses:
 *       200: { description: Tasks extracted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/detect-reminders:
 *   post:
 *     tags: [AI]
 *     operationId: aiDetectReminders
 *     summary: Detect reminder dates/times from natural language text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string, minLength: 10, maxLength: 2000 }
 *               timezone: { type: string, default: Asia/Calcutta }
 *               currentDateTime: { type: string, format: date-time }
 *               sourceChatId: { type: string }
 *     responses:
 *       200: { description: Reminders detected }
 *       400: { $ref: '#/components/responses/BadRequest' }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/productivity/tasks:
 *   get:
 *     tags: [AI]
 *     operationId: aiGetUserTasks
 *     summary: Get user's AI tasks
 *     responses:
 *       200: { description: Tasks retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/productivity/tasks/{id}:
 *   patch:
 *     tags: [AI]
 *     operationId: aiUpdateTaskStatus
 *     summary: Update AI task status
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema: { type: string }
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [status]
 *             properties:
 *               status: { type: string, enum: [open, done, pending, in_progress, completed, cancelled] }
 *     responses:
 *       200: { description: Task status updated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/productivity/reminders:
 *   post:
 *     tags: [AI]
 *     operationId: aiSuggestReminders
 *     summary: Suggest reminders from text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               text: { type: string }
 *               chatId: { type: string }
 *     responses:
 *       200: { description: Reminders suggested }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/productivity/calendar:
 *   post:
 *     tags: [AI]
 *     operationId: aiExtractCalendar
 *     summary: Extract calendar event from text
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Calendar event extracted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/productivity/digest:
 *   get:
 *     tags: [AI]
 *     operationId: aiGetDailyDigest
 *     summary: Get AI daily executive digest
 *     responses:
 *       200: { description: Daily digest retrieved }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/daily-brief:
 *   get:
 *     tags: [AI]
 *     operationId: aiGetDailyBrief
 *     summary: Generate AI daily brief
 *     responses:
 *       200: { description: Daily brief generated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/security/spam:
 *   post:
 *     tags: [AI]
 *     operationId: aiCheckSpam
 *     summary: Check text for spam indicators
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Spam check completed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/security/phishing:
 *   post:
 *     tags: [AI]
 *     operationId: aiCheckPhishing
 *     summary: Check text for phishing indicators
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Phishing check completed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/security/privacy:
 *   post:
 *     tags: [AI]
 *     operationId: aiScanPrivacyLeaks
 *     summary: Scan text for potential PII/privacy leaks
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *     responses:
 *       200: { description: Privacy scan completed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/security/moderate:
 *   post:
 *     tags: [AI]
 *     operationId: aiModerateContent
 *     summary: Evaluate content safety and moderation flags
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [text]
 *             properties:
 *               text: { type: string }
 *               targetUserId: { type: string }
 *     responses:
 *       200: { description: Content moderation evaluated }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/calling/caption:
 *   post:
 *     tags: [AI]
 *     operationId: aiCallCaption
 *     summary: Process live call caption chunk
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               audioChunk: { type: string }
 *               speakerId: { type: string }
 *               callId: { type: string }
 *     responses:
 *       200: { description: Call caption processed }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/calling/summarize:
 *   post:
 *     tags: [AI]
 *     operationId: aiSummarizeCall
 *     summary: Summarize a call transcript
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               transcript: { type: string }
 *               callId: { type: string }
 *               durationSeconds: { type: number }
 *     responses:
 *       200: { description: Call summarized }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/calling/minutes:
 *   post:
 *     tags: [AI]
 *     operationId: aiMeetingMinutes
 *     summary: Extract meeting minutes from a call transcript
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               transcript: { type: string }
 *               title: { type: string, default: Team Meeting }
 *     responses:
 *       200: { description: Meeting minutes extracted }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 * /ai/calling/noise-profile:
 *   get:
 *     tags: [AI]
 *     operationId: aiNoiseProfile
 *     summary: Get recommended WebRTC noise suppression profile
 *     responses:
 *       200: { description: Noise suppression profile }
 *       401: { $ref: '#/components/responses/Unauthorized' }
 *
 */
export {};
