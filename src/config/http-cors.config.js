import { corsOriginValidator } from "../shared/constants/app.constants.js";

export const httpCorsOptions = Object.freeze({
  origin: corsOriginValidator,
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  preflightContinue: false,
  optionsSuccessStatus: 204,
  maxAge: 600,
  allowedHeaders: [
    "content-type",
    "authorization",
    "accept",
    "x-requested-with",
    "x-device-id",
    "x-client-platform",
    "x-refresh-token",
    "x-chat-unlock-token",
    "x-unlock-token",
    "x-socket-id",
    "x-client-socket-id",
    "x-source-chat-id",
    "x-request-id",
    "cache-control",
    "pragma",
    "expires",
  ],
  exposedHeaders: [
    "authorization",
    "x-access-token",
    "x-auth-token",
    "x-refresh-token",
  ],
});

export default httpCorsOptions;
