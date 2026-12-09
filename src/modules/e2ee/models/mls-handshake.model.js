import mongoose from "mongoose";

/**
 * Opaque serialized RFC 9420 MLS handshake and ciphertext relay log
 * (Proposals, Commits, Welcomes, and MLS Application ciphertexts).
 */
const MlsHandshakeSchema = new mongoose.Schema(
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
    messageType: {
      type: String,
      enum: ["proposal", "commit", "welcome", "application"],
      required: true,
    },
    protocolVersion: {
      type: String,
      enum: ["mls-v3"],
      default: "mls-v3",
    },
    epoch: {
      type: Number,
      required: true,
      min: 0,
    },
    sequence: {
      type: Number,
      required: true,
      min: 1,
    },
    senderUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    senderDeviceId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    targetUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    targetDeviceId: {
      type: String,
      trim: true,
      maxlength: 128,
      default: null,
    },
    payload: {
      type: String,
      required: true,
      maxlength: 65536,
    },
    clientId: {
      type: String,
      trim: true,
      maxlength: 128,
      default: null,
    },
    consumedKeyPackageRefs: [
      {
        type: String,
        trim: true,
        maxlength: 256,
      },
    ],
    ackedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

MlsHandshakeSchema.index({ mlsGroupId: 1, epoch: 1, sequence: 1 });
MlsHandshakeSchema.index({
  targetUserId: 1,
  targetDeviceId: 1,
  messageType: 1,
  ackedAt: 1,
  createdAt: 1,
});
MlsHandshakeSchema.index(
  { senderUserId: 1, clientId: 1 },
  {
    unique: true,
    partialFilterExpression: { clientId: { $type: "string" } },
  },
);

const MlsHandshake = mongoose.model("MlsHandshake", MlsHandshakeSchema);

export default MlsHandshake;
