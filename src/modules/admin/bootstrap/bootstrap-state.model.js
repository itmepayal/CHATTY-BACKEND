import mongoose from "mongoose";

const BootstrapStateSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "super_admin_bootstrap",
    },
    completed: {
      type: Boolean,
      default: false,
    },
    inProgress: {
      type: Boolean,
      default: false,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    bootstrapAdminId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    attemptCount: {
      type: Number,
      default: 0,
    },
    lastAttemptAt: {
      type: Date,
      default: null,
    },
  },
  { timestamps: true },
);

const BootstrapState =
  mongoose.models.BootstrapState ||
  mongoose.model("BootstrapState", BootstrapStateSchema);

export default BootstrapState;
