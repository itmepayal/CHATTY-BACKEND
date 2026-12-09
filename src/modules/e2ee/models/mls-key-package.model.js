import mongoose from "mongoose";

/**
 * Public RFC 9420 MLS KeyPackage store for asynchronous session/group establishment.
 * Strictly stores public TLS-serialized KeyPackages only; private HPKE/init/signature keys
 * never leave client devices.
 */
const MlsKeyPackageSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    deviceId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 128,
    },
    keyPackageRef: {
      type: String,
      required: true,
      trim: true,
      maxlength: 256,
    },
    keyPackage: {
      type: String,
      required: true,
      maxlength: 16384,
    },
    ciphersuite: {
      type: Number,
      required: true,
      min: 1,
    },
    protocolVersion: {
      type: String,
      enum: ["mls-v3"],
      default: "mls-v3",
    },
    isLastResort: {
      type: Boolean,
      default: false,
    },
    status: {
      type: String,
      enum: ["available", "consumed", "revoked"],
      default: "available",
    },
    consumedAt: {
      type: Date,
      default: null,
    },
    consumedByUserId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    expiresAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  },
);

MlsKeyPackageSchema.index(
  { userId: 1, deviceId: 1, keyPackageRef: 1 },
  { unique: true },
);
MlsKeyPackageSchema.index({
  userId: 1,
  deviceId: 1,
  status: 1,
  isLastResort: 1,
  createdAt: 1,
});
MlsKeyPackageSchema.index({ expiresAt: 1 });

const MlsKeyPackage = mongoose.model("MlsKeyPackage", MlsKeyPackageSchema);

export default MlsKeyPackage;
