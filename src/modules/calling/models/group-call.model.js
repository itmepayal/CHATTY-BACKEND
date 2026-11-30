import mongoose from "mongoose";
import {
  CALL_ALL_STATUSES,
  CALL_CONNECTION_TYPE,
  CALL_END_ACTOR_TYPE,
} from "../constants/call.constants.js";
import { QualitySummarySchema as GroupQualitySummarySchema } from "./quality-summary.schema.js";

const GroupCallTimelineEntrySchema = new mongoose.Schema(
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

const GroupParticipantEventSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    event: {
      type: String,
      enum: ["joined", "left", "kicked", "host_transferred", "disconnected"],
      required: true,
    },
    at: { type: Date, required: true, default: Date.now },
    reason: { type: String, default: "", maxlength: 120 },
  },
  { _id: false },
);

const GroupCallSchema = mongoose.Schema(
  {
    callId: {
      type: String,
      unique: true,
      sparse: true,
    },
    groupId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Group",
      required: true,
      index: true,
    },
    startedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    hostId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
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
      default: null,
    },
    endedAt: {
      type: Date,
    },
    lastHeartbeatAt: {
      type: Date,
      default: null,
    },
    duration: {
      type: Number,
      default: 0,
      min: 0,
    },
    endedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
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
      type: GroupQualitySummarySchema,
      default: null,
    },
    participantEvents: {
      type: [GroupParticipantEventSchema],
      default: undefined,
    },
    timeline: {
      type: [GroupCallTimelineEntrySchema],
      default: undefined,
    },
    participants: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
    maxParticipants: {
      type: Number,
      default: 1,
      min: 1,
    },
    readBy: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
      },
    ],
  },
  { timestamps: true },
);

GroupCallSchema.index({ groupId: 1, createdAt: -1 });
GroupCallSchema.index({ startedBy: 1, createdAt: -1 });
GroupCallSchema.index({ participants: 1, createdAt: -1 });
GroupCallSchema.index({ readBy: 1 });
GroupCallSchema.index({ status: 1, startedAt: -1 });
GroupCallSchema.index({ type: 1, startedAt: -1 });
GroupCallSchema.index({ endReason: 1, startedAt: -1 });
GroupCallSchema.index({ groupId: 1, status: 1, startedAt: -1 });
GroupCallSchema.index({ status: 1, lastHeartbeatAt: 1 });

const GroupCall = mongoose.model("GroupCall", GroupCallSchema);
export default GroupCall;
