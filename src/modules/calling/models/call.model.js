import mongoose from "mongoose";
import {
  CALL_ALL_STATUSES,
  CALL_CONNECTION_TYPE,
  CALL_END_ACTOR_TYPE,
} from "../constants/call.constants.js";
import { QualitySummarySchema } from "./quality-summary.schema.js";

const CallTimelineEntrySchema = new mongoose.Schema(
  {
    state: { type: String, required: true, maxlength: 40 },
    at: { type: Date, required: true, default: Date.now },
    actorId: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
    actorType: {
      type: String,
      enum: Object.values(CALL_END_ACTOR_TYPE),
      default: CALL_END_ACTOR_TYPE.SYSTEM,
    },
    reason: { type: String, default: "", maxlength: 120 },
  },
  { _id: false },
);

const CallSchema = mongoose.Schema(
  {
    callId: {
      type: String,
      unique: true,
      sparse: true,
    },
    callerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    receiverId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: ["audio", "video"],
      required: true,
    },
    status: {
      type: String,
      enum: CALL_ALL_STATUSES,
      required: true,
      index: true,
    },
    startedAt: {
      type: Date,
      required: true,
    },
    answeredAt: {
      type: Date,
    },
    endedAt: {
      type: Date,
    },
    lastHeartbeatAt: {
      type: Date,
      default: null,
    },
    reconnectingAt: {
      type: Date,
      default: null,
    },
    reconnectCount: {
      type: Number,
      default: 0,
      min: 0,
    },
    duration: {
      type: Number,
      default: 0,
      min: 0,
    },
    activeDuration: {
      type: Number,
      default: 0,
      min: 0,
    },
    holdDuration: {
      type: Number,
      default: 0,
      min: 0,
    },
    holdCycles: {
      type: Number,
      default: 0,
      min: 0,
    },
    holdOwnerId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    holdStartedAt: {
      type: Date,
      default: null,
    },
    holdStateVersion: {
      type: Number,
      default: 0,
    },
    endedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
    },
    endedByType: {
      type: String,
      enum: [...Object.values(CALL_END_ACTOR_TYPE), null],
      default: null,
    },
    endReason: {
      type: String,
      default: "",
    },
    connectionType: {
      type: String,
      enum: Object.values(CALL_CONNECTION_TYPE),
      default: CALL_CONNECTION_TYPE.UNKNOWN,
    },
    qualitySummary: {
      type: QualitySummarySchema,
      default: null,
    },
    timeline: {
      type: [CallTimelineEntrySchema],
      default: undefined,
    },
    seen: {
      type: Boolean,
      default: false,
      index: true,
    },
    seenAt: {
      type: Date,
    },
    readBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    deletedFor: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
  },
  { timestamps: true },
);

CallSchema.index({ callerId: 1, createdAt: -1 });
CallSchema.index({ receiverId: 1, createdAt: -1 });
CallSchema.index({ callerId: 1, receiverId: 1, createdAt: -1 });
CallSchema.index({ receiverId: 1, seen: 1 });
CallSchema.index({ receiverId: 1, readBy: 1 });
CallSchema.index({ deletedFor: 1 });
CallSchema.index({ status: 1, startedAt: -1 });
CallSchema.index({ type: 1, startedAt: -1 });
CallSchema.index({ endReason: 1, startedAt: -1 });
CallSchema.index({ callerId: 1, status: 1, startedAt: -1 });
CallSchema.index({ receiverId: 1, status: 1, startedAt: -1 });
CallSchema.index({ status: 1, lastHeartbeatAt: 1 });

const Call = mongoose.model("Call", CallSchema);
export { Call };
export default Call;
