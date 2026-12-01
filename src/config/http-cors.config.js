import { corsOriginValidator } from "../shared/constants/app.constants.js";

export const httpCorsOptions = Object.freeze({
  origin: corsOriginValidator,
  credentials: true,
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
  optionsSuccessStatus: 204,
  allowedHeaders: [
    "content-type",
    "authorization",
    "x-refresh-token",
    "x-chat-unlock-token",
    "cache-control",
    "pragma",
    "expires",
    "x-source-chat-id",
  ],
});

export default httpCorsOptions;
