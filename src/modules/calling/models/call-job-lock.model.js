import mongoose from "mongoose";

const CallJobLockSchema = new mongoose.Schema(
  {
    _id: { type: String, required: true },
    ownerId: { type: String, required: true },
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
    updatedAt: { type: Date, default: Date.now },
  },
  { versionKey: false },
);

const CallJobLock = mongoose.model("CallJobLock", CallJobLockSchema);

export default CallJobLock;
