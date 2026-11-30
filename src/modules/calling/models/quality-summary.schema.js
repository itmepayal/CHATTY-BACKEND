import mongoose from "mongoose";
import { CALL_CONNECTION_TYPE } from "../constants/call.constants.js";

const PerUserQualitySchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    qualityBand: {
      type: String,
      enum: ["excellent", "good", "poor", "unavailable"],
      default: "unavailable",
    },
    qualityScore: { type: Number, default: null, min: 0, max: 100 },
    avgRttMs: { type: Number, default: null, min: 0 },
    avgJitterMs: { type: Number, default: null, min: 0 },
    packetLossPercent: { type: Number, default: null, min: 0, max: 100 },
    incomingBitrateKbps: { type: Number, default: null, min: 0 },
    outgoingBitrateKbps: { type: Number, default: null, min: 0 },
    fps: { type: Number, default: null, min: 0 },
    audioCodec: { type: String, default: null, maxlength: 40 },
    videoCodec: { type: String, default: null, maxlength: 40 },
    candidateType: {
      type: String,
      enum: Object.values(CALL_CONNECTION_TYPE),
      default: CALL_CONNECTION_TYPE.UNKNOWN,
    },
    updatedAt: { type: Date, default: null },
  },
  { _id: false },
);

export const QualitySummarySchema = new mongoose.Schema(
  {
    sampleCount: { type: Number, default: 0, min: 0 },
    avgJitterMs: { type: Number, default: null, min: 0 },
    maxJitterMs: { type: Number, default: null, min: 0 },
    packetLossPercent: { type: Number, default: null, min: 0, max: 100 },
    avgRttMs: { type: Number, default: null, min: 0 },
    maxRttMs: { type: Number, default: null, min: 0 },
    bitrateKbps: { type: Number, default: null, min: 0 },
    incomingBitrateKbps: { type: Number, default: null, min: 0 },
    outgoingBitrateKbps: { type: Number, default: null, min: 0 },
    availableOutgoingBitrateKbps: { type: Number, default: null, min: 0 },
    candidateType: {
      type: String,
      enum: Object.values(CALL_CONNECTION_TYPE),
      default: CALL_CONNECTION_TYPE.UNKNOWN,
    },
    relayUsed: { type: Boolean, default: false },
    qualityScore: { type: Number, default: null, min: 0, max: 100 },
    overallQualityBand: {
      type: String,
      enum: ["excellent", "good", "poor", "unavailable"],
      default: "unavailable",
    },
    audioQualityBand: {
      type: String,
      enum: ["excellent", "good", "poor", "unavailable"],
      default: "unavailable",
    },
    videoQualityBand: {
      type: String,
      enum: ["excellent", "good", "poor", "unavailable"],
      default: "unavailable",
    },
    connectionState: { type: String, default: "unknown", maxlength: 32 },
    audio: {
      packetsReceived: { type: Number, default: null, min: 0 },
      packetsLost: { type: Number, default: null, min: 0 },
      jitterMs: { type: Number, default: null, min: 0 },
      bitrateKbps: { type: Number, default: null, min: 0 },
      codec: { type: String, default: null, maxlength: 40 },
      status: { type: String, default: "unknown", maxlength: 24 },
    },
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
    perUserQuality: {
      type: [PerUserQualitySchema],
      default: undefined,
    },
    lastSampledAt: { type: Date, default: null },
    updatedAt: { type: Date, default: null },
  },
  { _id: false },
);
