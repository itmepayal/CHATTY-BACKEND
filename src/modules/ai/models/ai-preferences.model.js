import mongoose from "mongoose";

const aiPreferencesSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      unique: true,
      index: true,
    },
    preferredStyle: {
      type: String,
      enum: ["concise", "detailed", "friendly", "professional"],
      default: "friendly",
    },
    defaultLanguage: {
      type: String,
      default: "en",
    },
    customPersona: {
      type: String,
      default: "",
      maxLength: 500,
    },
    optOutPersonalization: {
      type: Boolean,
      default: false,
    },
    memoryEnabled: { type: Boolean, default: true },
  },
  { timestamps: true },
);

export const AIPreferences =
  mongoose.models.AIPreferences ||
  mongoose.model("AIPreferences", aiPreferencesSchema);

export default AIPreferences;
