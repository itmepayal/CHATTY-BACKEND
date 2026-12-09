import mongoose from "mongoose";

/**
 * Public MLS (RFC 9420) conversation relay state.
 * Stores ONLY public group routing metadata and monotonic epoch counters.
 * Epoch secrets, tree secrets, and private keys are never persisted on the backend.
 */
const MlsConversationSchema = new mongoose.Schema(
  {
    conversationType: {
      type: String,
      enum: ["dm", "group"],
      required: true,
    },
    conversationId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 160,
    },
    mlsGroupId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    participantUserIds: [
      {
        type: mongoose.Schema.Types.ObjectId,
        ref: "User",
        required: true,
      },
    ],
    protocolVersion: {
      type: String,
      enum: ["mls-v3"],
      default: "mls-v3",
    },
    ciphersuite: {
      type: Number,
      required: true,
      min: 1,
    },
    epoch: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastCommitSequence: {
      type: Number,
      default: 0,
      min: 0,
    },
    createdByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    createdByDeviceId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
  },
  {
    timestamps: true,
  },
);

MlsConversationSchema.index(
  { conversationType: 1, conversationId: 1 },
  { unique: true },
);
MlsConversationSchema.index({ mlsGroupId: 1 }, { unique: true });
MlsConversationSchema.index({ participantUserIds: 1 });

const MlsConversation = mongoose.model("MlsConversation", MlsConversationSchema);

export default MlsConversation;
