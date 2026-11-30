import mongoose from "mongoose";

const BadgeAutomationConfigSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: "badge_automation_global",
    },
    globalEnabled: {
      type: Boolean,
      default: true,
    },
    disabledCriteriaTypes: {
      type: [String],
      default: [],
    },
    updatedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      default: null,
    },
    updatedReason: {
      type: String,
      default: "",
      maxlength: 500,
    },
  },
  {
    timestamps: true,
  },
);

const BadgeAutomationConfig =
  mongoose.models.BadgeAutomationConfig ||
  mongoose.model("BadgeAutomationConfig", BadgeAutomationConfigSchema);

export { BadgeAutomationConfig };
export default BadgeAutomationConfig;
