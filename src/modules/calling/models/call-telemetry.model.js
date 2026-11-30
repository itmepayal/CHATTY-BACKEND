import mongoose from "mongoose";
import { CALL_CONNECTION_TYPE } from "../constants/call.constants.js";

const CallTelemetrySchema = new mongoose.Schema(
  {
    callId: { type: String, required: true, index: true },
    kind: { type: String, enum: ["direct", "group"], required: true },
    sessionId: { type: String, default: null },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    peerUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    seq: { type: Number, default: 0, min: 0 },
    bucketStart: { type: Date, required: true, index: true },
    sampledAt: { type: Date, required: true },

    // Network quality
    rttMs: { type: Number, default: null, min: 0 },
    jitterMs: { type: Number, default: null, min: 0 },
    packetLossPercent: { type: Number, default: null, min: 0, max: 100 },
    incomingBitrateKbps: { type: Number, default: null, min: 0 },
    outgoingBitrateKbps: { type: Number, default: null, min: 0 },
    availableOutgoingBitrateKbps: { type: Number, default: null, min: 0 },

    // Audio quality
    audio: {
      packetsReceived: { type: Number, default: null, min: 0 },
      packetsLost: { type: Number, default: null, min: 0 },
      jitterMs: { type: Number, default: null, min: 0 },
      bitrateKbps: { type: Number, default: null, min: 0 },
      codec: { type: String, default: null, maxlength: 40 },
      status: { type: String, default: "unknown", maxlength: 24 },
    },

    // Video quality
    video: {
      packetsReceived: { type: Number, default: null, min: 0 },
      packetsLost: { type: Number, default: null, min: 0 },
      bitrateKbps: { type: Number, default: null, min: 0 },
      fps: { type: Number, default: null, min: 0 },
      frameWidth: { type: Number, default: null, min: 0 },
      frameHeight: { type: Number, default: null, min: 0 },
      framesDropped: { type: Number, default: null, min: 0 },
      codec: { type: String, default: null, maxlength: 40 },
      status: { type: String, default: "unknown", maxlength: 24 },
    },

    // Connection quality (privacy-safe: no IPs or candidate addresses)
    connection: {
      iceConnectionState: { type: String, default: "unknown", maxlength: 32 },
      iceGatheringState: { type: String, default: "unknown", maxlength: 32 },
      peerConnectionState: { type: String, default: "unknown", maxlength: 32 },
      candidateType: {
        type: String,
        enum: Object.values(CALL_CONNECTION_TYPE),
        default: CALL_CONNECTION_TYPE.UNKNOWN,
      },
      relayUsed: { type: Boolean, default: false },
      transportProtocol: { type: String, default: null, maxlength: 16 },
      connectionEstablishmentMs: { type: Number, default: null, min: 0 },
    },

    qualityBand: {
      type: String,
      enum: ["excellent", "good", "poor", "unavailable"],
      default: "unavailable",
    },
    qualityScore: { type: Number, default: null, min: 0, max: 100 },

    expiresAt: {
      type: Date,
      required: true,
      index: { expires: 0 },
    },
  },
  { timestamps: true },
);

CallTelemetrySchema.index({ callId: 1, userId: 1, peerUserId: 1, bucketStart: 1 }, { unique: true });
CallTelemetrySchema.index({ sampledAt: -1 });

const CallTelemetry = mongoose.model("CallTelemetry", CallTelemetrySchema);
export default CallTelemetry;
