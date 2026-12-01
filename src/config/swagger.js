import path from "path";
import { fileURLToPath } from "url";
import swaggerJSDoc from "swagger-jsdoc";
import swaggerUi from "swagger-ui-express";
import {
  swaggerEnabled,
  swaggerServerUrl,
} from "../shared/constants/app.constants.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const objectId = (example = "665f1c2e9b1e8a0012a4b123") => ({
  type: "string",
  example,
});

const imageAttachment = {
  type: "object",
  properties: {
    public_id: { type: "string" },
    url: { type: "string", example: "https://res.cloudinary.com/.../img.jpg" },
  },
};

const fileAttachment = {
  type: "object",
  properties: {
    public_id: { type: "string" },
    url: { type: "string" },
    name: { type: "string", example: "report.pdf" },
    size: { type: "number", example: 204800 },
    mimeType: { type: "string", example: "application/pdf" },
    resourceType: { type: "string", example: "raw" },
  },
};

const audioAttachment = {
  type: "object",
  properties: {
    public_id: { type: "string" },
    url: { type: "string" },
    duration: { type: "number", example: 12.5 },
    mimeType: { type: "string", example: "audio/webm" },
    resourceType: { type: "string", example: "video" },
  },
};

const errorResponse = (description) => ({
  description,
  content: {
    "application/json": {
      schema: { $ref: "#/components/schemas/ErrorResponse" },
    },
  },
});

const options = {
  definition: {
    openapi: "3.0.3",
    info: {
      title: "Chat App API",
      version: "1.0.0",
      description: "API documentation for the chat application.",
    },
    servers: [
      {
        url: swaggerServerUrl,
        description:
          process.env.NODE_ENV === "production"
            ? "Production Server"
            : "Local Development Server",
      },
    ],
    components: {
      securitySchemes: {
        bearerAuth: {
          type: "http",
          scheme: "bearer",
          bearerFormat: "JWT",
        },
      },
      parameters: {
        UserId: {
          in: "path",
          name: "id",
          required: true,
          schema: { type: "string" },
          description: "MongoDB ObjectId of the user",
        },
        GroupId: {
          in: "path",
          name: "groupId",
          required: true,
          schema: { type: "string" },
          description: "MongoDB ObjectId of the group",
        },
        GroupPathId: {
          in: "path",
          name: "id",
          required: true,
          schema: { type: "string" },
          description: "MongoDB ObjectId of the group",
        },
        MessageId: {
          in: "path",
          name: "messageId",
          required: true,
          schema: { type: "string" },
          description: "MongoDB ObjectId of the message",
        },
        SessionId: {
          in: "path",
          name: "sessionId",
          required: true,
          schema: { type: "string" },
          description: "MongoDB ObjectId of the session",
        },
        Page: {
          in: "query",
          name: "page",
          schema: { type: "integer", minimum: 1, default: 1 },
        },
        Limit: {
          in: "query",
          name: "limit",
          schema: { type: "integer", minimum: 1, maximum: 100, default: 20 },
        },
      },
      schemas: {
        User: {
          type: "object",
          properties: {
            _id: objectId(),
            id: objectId(),
            email: { type: "string", example: "jane@example.com" },
            fullName: { type: "string", example: "Jane Doe" },
            username: { type: "string", example: "jane_doe" },
            phone: { type: "string", example: "+91 98765 43210" },
            gender: {
              type: "string",
              enum: ["Female", "Male", "Other", "Prefer not to say", ""],
            },
            dob: { type: "string", format: "date" },
            location: { type: "string", example: "Ahmedabad" },
            website: { type: "string", example: "https://example.com" },
            bio: { type: "string", example: "Hello there!" },
            timezone: { type: "string", example: "Asia/Kolkata" },
            avatar: imageAttachment,
            blockedUsers: { type: "array", items: { type: "string" } },
            favorites: { type: "array", items: { type: "string" } },
            lastSeen: { type: "string", format: "date-time" },
            twoFactorEnabled: { type: "boolean" },
            loginAlerts: { type: "boolean" },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        PrivacySettings: {
          type: "object",
          properties: {
            showOnlineStatus: { type: "boolean" },
            onlineStatusVisibility: {
              type: "string",
              enum: ["everyone", "contacts", "nobody"],
              default: "everyone",
            },
            readReceipts: { type: "boolean" },
            typingIndicator: { type: "boolean" },
            lastSeenVisibility: {
              type: "string",
              enum: ["everyone", "contacts", "nobody"],
              default: "contacts",
            },
            profilePhotoVisibility: {
              type: "string",
              enum: ["everyone", "contacts", "nobody"],
              default: "everyone",
            },
            aboutVisibility: {
              type: "string",
              enum: ["everyone", "contacts", "nobody"],
              default: "contacts",
            },
            groupAddPermission: {
              type: "string",
              enum: ["everyone", "contacts", "nobody"],
              default: "contacts",
            },
          },
        },
        ChatPrefs: {
          type: "object",
          properties: {
            enterToSend: { type: "boolean" },
            largeEmoji: { type: "boolean" },
            autoScroll: { type: "boolean" },
          },
        },
        Appearance: {
          type: "object",
          properties: {
            theme: { type: "string", example: "light" },
            fontSize: { type: "string", enum: ["sm", "md", "lg"] },
            bubbleStyle: {
              type: "string",
              enum: ["rounded", "soft", "sharp"],
            },
            density: { type: "string", enum: ["comfortable", "compact"] },
            showTimestamps: { type: "boolean" },
            timeFormat: { type: "string", enum: ["12h", "24h"] },
          },
        },

        Session: {
          type: "object",
          properties: {
            id: objectId(),
            device: { type: "string", example: "MacBook Pro" },
            browser: { type: "string", example: "Chrome" },
            os: { type: "string", example: "macOS" },
            deviceType: { type: "string", example: "desktop" },
            location: { type: "string", example: "Ahmedabad, IN" },
            lastActivity: { type: "string", format: "date-time" },
            createdAt: { type: "string", format: "date-time" },
            lastActiveLabel: { type: "string", example: "5 minutes ago" },
            current: { type: "boolean" },
          },
        },

        ImageAttachment: imageAttachment,
        FileAttachment: fileAttachment,
        AudioAttachment: audioAttachment,

        Reaction: {
          type: "object",
          properties: {
            userId: objectId(),
            emoji: { type: "string", example: "👍" },
          },
          required: ["userId", "emoji"],
        },
        Message: {
          type: "object",
          properties: {
            _id: objectId(),
            senderId: objectId(),
            receiverId: objectId(),
            text: { type: "string", example: "Hey, how are you?" },
            image: { $ref: "#/components/schemas/ImageAttachment" },
            file: { $ref: "#/components/schemas/FileAttachment" },
            audio: { $ref: "#/components/schemas/AudioAttachment" },
            clientId: {
              type: "string",
              description: "Client-generated id used to de-duplicate sends",
            },
            reactions: {
              type: "array",
              items: { $ref: "#/components/schemas/Reaction" },
            },
            deletedFor: { type: "array", items: { type: "string" } },
            isDeleted: { type: "boolean", default: false },
            deletedAt: { type: "string", format: "date-time", nullable: true },
            status: {
              type: "string",
              enum: ["sent", "delivered", "seen"],
              default: "sent",
            },
            deliveredAt: { type: "string", format: "date-time" },
            seenAt: { type: "string", format: "date-time" },
            receiverReadAt: {
              type: "string",
              format: "date-time",
              nullable: true,
            },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        SendMessageRequest: {
          type: "object",
          description: "Provide text and/or one attachment.",
          properties: {
            text: { type: "string" },
            image: { type: "string", format: "binary" },
            file: { type: "string", format: "binary" },
            audio: { type: "string", format: "binary" },
            clientId: { type: "string" },
          },
        },

        GroupMember: {
          type: "object",
          properties: {
            userId: objectId(),
            role: {
              type: "string",
              enum: ["admin", "member"],
              default: "member",
            },
            joinedAt: { type: "string", format: "date-time" },
          },
        },
        Group: {
          type: "object",
          properties: {
            _id: objectId(),
            name: {
              type: "string",
              minLength: 2,
              maxLength: 50,
              example: "Project Team",
            },
            avatar: imageAttachment,
            owner: objectId(),
            members: {
              type: "array",
              items: { $ref: "#/components/schemas/GroupMember" },
            },
            lastMessageAt: { type: "string", format: "date-time" },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },
        CreateGroupRequest: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 2, maxLength: 50 },
            members: {
              type: "array",
              items: { type: "string" },
              description: "User ids to add",
            },
            avatar: { type: "string", format: "binary" },
          },
        },
        GroupMessage: {
          type: "object",
          properties: {
            _id: objectId(),
            groupId: objectId(),
            senderId: objectId(),
            text: { type: "string", maxLength: 2000 },
            image: { $ref: "#/components/schemas/ImageAttachment" },
            file: { $ref: "#/components/schemas/FileAttachment" },
            audio: { $ref: "#/components/schemas/AudioAttachment" },
            clientId: { type: "string" },
            readBy: { type: "array", items: { type: "string" } },
            silentReadBy: { type: "array", items: { type: "string" } },
            createdAt: { type: "string", format: "date-time" },
            updatedAt: { type: "string", format: "date-time" },
          },
        },

        ApiResponse: {
          type: "object",
          properties: {
            statusCode: { type: "integer", example: 200 },
            data: { type: "object", nullable: true },
            message: { type: "string" },
            success: { type: "boolean", example: true },
          },
        },
        ErrorResponse: {
          type: "object",
          properties: {
            statusCode: { type: "integer", example: 400 },
            message: { type: "string", example: "Something went wrong." },
            success: { type: "boolean", example: false },
          },
        },
      },
      responses: {
        BadRequest: errorResponse("Validation error"),
        Unauthorized: errorResponse("User not authenticated"),
        Forbidden: errorResponse("You don't have permission"),
        NotFound: errorResponse("Resource not found"),
        Conflict: errorResponse("Conflict with existing resource"),
        TooManyRequests: {
          description: "Rate limit exceeded (or AI provider quota reached)",
          headers: {
            "RateLimit-Limit": { schema: { type: "integer" } },
            "RateLimit-Remaining": { schema: { type: "integer" } },
            "RateLimit-Reset": { schema: { type: "integer" } },
          },
          content: {
            "application/json": {
              schema: { $ref: "#/components/schemas/ErrorResponse" },
            },
          },
        },
        InternalServerError: errorResponse("Internal server error"),
        ServiceUnavailable: errorResponse("Service temporarily unavailable"),
      },
    },
    security: [{ bearerAuth: [] }],
    tags: [
      {
        name: "System & Health",
        description: "System health check (server + database)",
      },
      {
        name: "Auth",
        description:
          "Register, login, logout, password management, 2FA, account deletion",
      },
      {
        name: "Sessions",
        description: "List and revoke active login sessions",
      },
      {
        name: "Users",
        description:
          "Profile, avatar, app/chat lock, QR codes, privacy, appearance, chat preferences, block/favorite, badges, E2EE public keys",
      },
      {
        name: "Contacts",
        description:
          "Search users, manage contact list, contact requests, nicknames, mutual contacts, contact-based chat list",
      },
      {
        name: "Messages",
        description:
          "Direct (1-to-1) messaging: send, edit, delete, react, polls, threads, view-once, pin, forward, schedule, search, disappearing, archive, report",
      },
      {
        name: "Scheduled Messages",
        description:
          "Create, list, update, cancel, and send scheduled messages immediately",
      },
      {
        name: "Saved Messages",
        description:
          "Save messages, create personal notes, organize with folders/tags/categories",
      },
      {
        name: "Groups",
        description:
          "Group creation, invitations, membership, messaging, polls, threads, reactions, E2EE keys, disappearing messages, archive",
      },
      {
        name: "Location",
        description:
          "Live and current location sharing for direct chats and groups",
      },
      {
        name: "E2EE",
        description:
          "Multi-device End-to-End Encryption key backup, restoration, device registry, device linking, and public key discovery",
      },
      {
        name: "Calls",
        description:
          "1-to-1 call history, ICE servers, telemetry, caption translation",
      },
      { name: "Group Calls", description: "Group call history" },
      {
        name: "Notifications",
        description: "In-app notification inbox, read status, and cleanup",
      },
      {
        name: "Settings",
        description:
          "User notification settings, preferences, chat mute, web push subscriptions, and public non-sensitive runtime platform settings",
      },
      {
        name: "Stories",
        description:
          "Ephemeral 24h stories feed, creation, views, reactions, replies, and viewers",
      },
      {
        name: "Gifts",
        description:
          "Virtual gift catalog, coin wallet, daily bonus, sending gifts, and favorites",
      },
      {
        name: "Badges",
        description:
          "Badge catalog, achievements, earned badges, featured badge, and visibility",
      },
      {
        name: "Stickers",
        description:
          "Sticker marketplace, user library, favorites, recents, and creator studio",
      },
      {
        name: "AI",
        description:
          "AI chatbot, assistant chat, writing tools, translation, summarization, voice studio, productivity, security, and calling AI",
      },
      {
        name: "Tasks & Reminders",
        description:
          "AI-extracted and user-managed tasks and reminders with web push notifications",
      },
      {
        name: "Landing Page",
        description: "Public published landing page content",
      },
      {
        name: "Admin - Auth & Bootstrap",
        description:
          "Super Admin one-time bootstrap, admin login, 2FA/MFA verification, enrollment, refresh, logout, and invitation acceptance",
      },
      {
        name: "Admin - Governance & RBAC",
        description:
          "RBAC matrix, policy simulation, role assignment, admin invitations, and admin account governance (Super Admin & RBAC)",
      },
      {
        name: "Admin - Users & Sessions",
        description:
          "Admin user management (suspend, reactivate, ban, deactivate, delete) and active session revocation",
      },
      {
        name: "Admin - Groups & Moderation",
        description:
          "Admin group governance, moderation workspace, user reports, and AI safety reports",
      },
      {
        name: "Admin - Calls & Stories",
        description:
          "Admin call monitoring, live call termination, WebRTC telemetry exports, and story moderation",
      },
      {
        name: "Admin - Notifications & AI",
        description:
          "Admin broadcast control center, delivery logs/retries, AI quotas, feature policies, and provider controls",
      },
      {
        name: "Admin - Analytics, Audit & Security",
        description:
          "Platform analytics, executive/CSV exports, immutable audit logs, and security event monitoring",
      },
      {
        name: "Admin - System, Settings & Content",
        description:
          "System health probes, email health, platform settings, and Landing Page CMS management",
      },
      {
        name: "Admin - Badges: Users",
        description: "Search users and review a user's badge profile",
      },
      {
        name: "Admin - Badges: Awards",
        description: "Manually award, revoke and restore badge awards",
      },
      {
        name: "Admin - Badges: Automation",
        description:
          "Badge auto-award rules and configuration (update is Super Admin only)",
      },
      {
        name: "Admin - Badges: Audit",
        description: "Badge governance audit logs",
      },
      {
        name: "Admin - Badges: Catalog",
        description: "Create, update, list and manage badge definitions",
      },
      {
        name: "Admin - Gifts",
        description: "Manage gift catalog, pricing and gift transactions",
      },
      {
        name: "Admin - Stickers",
        description: "Manage sticker packs and stickers",
      },
    ],
  },
  apis: [path.resolve(__dirname, "../docs/*.js")],
};

const swaggerSpec = swaggerJSDoc(options);

export const setupSwagger = (app) => {
  if (
    process.env.NODE_ENV === "production" &&
    process.env.SWAGGER_ENABLED !== "true"
  ) {
    return;
  }
  app.use(
    "/api-docs",
    swaggerUi.serve,
    swaggerUi.setup(swaggerSpec, {
      explorer: true,
      swaggerOptions: { persistAuthorization: true },
    }),
  );
  app.get("/api-docs.json", (_req, res) => res.json(swaggerSpec));
};

export default swaggerSpec;
