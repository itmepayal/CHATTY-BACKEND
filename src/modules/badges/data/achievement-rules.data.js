import { RARITY_POINTS } from "../models/badge.model.js";

export const ACHIEVEMENT_RULE_DEFINITIONS = Object.freeze({
  messages_sent: {
    type: "messages_sent",
    label: "Messages Sent",
    description: "Counts direct and group messages sent by the user.",
    backendSupported: true,
    triggerSources: ["Direct Messaging", "Group Messaging"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active on direct and group message delivery.",
  },
  replies_sent: {
    type: "replies_sent",
    label: "Contextual Replies Sent",
    description: "Counts replies referencing an earlier direct or group message.",
    backendSupported: true,
    triggerSources: ["Direct Messaging (Reply)", "Group Messaging (Reply)"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when sending message replies.",
  },
  stickers_sent: {
    type: "stickers_sent",
    label: "Stickers Sent",
    description: "Counts expressive sticker messages sent across conversations.",
    backendSupported: true,
    triggerSources: ["Direct Messaging (Sticker)", "Group Messaging (Sticker)"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when sending sticker messages.",
  },
  stickers_installed: {
    type: "stickers_installed",
    label: "Sticker Packs Installed",
    description: "Counts sticker packs installed from the Sticker Marketplace.",
    backendSupported: true,
    triggerSources: ["Sticker Marketplace"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when installing sticker packs.",
  },
  media_sent: {
    type: "media_sent",
    label: "Media & Files Shared",
    description: "Counts photos, videos, audio clips, and files sent in chats.",
    backendSupported: true,
    triggerSources: ["Direct Messaging", "Group Messaging"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when sending media attachments.",
  },
  conversations_started: {
    type: "conversations_started",
    label: "Conversations Started",
    description: "Counts unique direct conversations initiated by the user.",
    backendSupported: true,
    triggerSources: ["Direct Messaging"],
    evaluationMode: "unique_snapshot",
    statusNote: "Tracks distinct direct chat recipients messaged by the user.",
  },
  night_owl_nights: {
    type: "night_owl_nights",
    label: "Late-Night Chat Nights",
    description: "Counts distinct nights with messaging activity between 22:00 and 05:00.",
    backendSupported: true,
    triggerSources: ["Direct Messaging", "Group Messaging"],
    evaluationMode: "daily_dedup",
    statusNote: "Live date-deduplicated night activity tracking active.",
  },
  contacts_count: {
    type: "contacts_count",
    label: "Accepted Contacts",
    description: "Tracks the user's verified contact count.",
    backendSupported: true,
    triggerSources: ["Contacts Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation evaluates current verified contact count when contacts are added or accepted.",
  },
  connection_requests_received: {
    type: "connection_requests_received",
    label: "Connection Requests Received",
    description: "Counts incoming contact requests received from other users.",
    backendSupported: true,
    triggerSources: ["Contacts Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when receiving contact requests.",
  },
  unique_users_interacted: {
    type: "unique_users_interacted",
    label: "Unique Users Interacted",
    description: "Counts distinct users the member has conversed with directly.",
    backendSupported: true,
    triggerSources: ["Direct Messaging"],
    evaluationMode: "unique_snapshot",
    statusNote: "Tracks unique conversation partners verified server-side.",
  },
  groups_created: {
    type: "groups_created",
    label: "Groups Created",
    description: "Counts group conversations created by the user.",
    backendSupported: true,
    triggerSources: ["Groups Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active on group creation.",
  },
  groups_joined: {
    type: "groups_joined",
    label: "Groups Joined",
    description: "Counts group conversations the user belongs to or joined.",
    backendSupported: true,
    triggerSources: ["Groups Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation tracks group memberships.",
  },
  groups_participated: {
    type: "groups_participated",
    label: "Active Groups Participated",
    description: "Counts distinct groups where the user has actively sent messages.",
    backendSupported: true,
    triggerSources: ["Group Messaging"],
    evaluationMode: "unique_snapshot",
    statusNote: "Live automation tracks distinct groups with user participation.",
  },
  group_messages_sent: {
    type: "group_messages_sent",
    label: "Group Messages Sent",
    description: "Counts messages sent inside group conversations.",
    backendSupported: true,
    triggerSources: ["Group Messaging"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active on group message delivery.",
  },
  communities_joined: {
    type: "communities_joined",
    label: "Communities Joined",
    description: "Counts public community groups joined by the user.",
    backendSupported: true,
    triggerSources: ["Groups & Communities Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation tracks public community memberships.",
  },
  communities_created: {
    type: "communities_created",
    label: "Communities Created",
    description: "Counts public communities founded and managed by the user.",
    backendSupported: true,
    triggerSources: ["Groups & Communities Service"],
    evaluationMode: "incremental",
    statusNote: "Live automation tracks public community creation.",
  },
  community_contributions: {
    type: "community_contributions",
    label: "Community Contributions",
    description: "Counts messages and interactions contributed in public communities.",
    backendSupported: true,
    triggerSources: ["Group Messaging"],
    evaluationMode: "incremental",
    statusNote: "Live automation tracks active contributions in public communities.",
  },
  stories_published: {
    type: "stories_published",
    label: "Stories Published",
    description: "Counts visual stories published by the user.",
    backendSupported: true,
    triggerSources: ["Stories Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when publishing stories.",
  },
  story_views_received: {
    type: "story_views_received",
    label: "Story Views Received",
    description: "Counts unique views received across the user's published stories.",
    backendSupported: true,
    triggerSources: ["Stories Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when others view your stories.",
  },
  gifts_sent: {
    type: "gifts_sent",
    label: "Virtual Gifts Sent",
    description: "Counts virtual gifts sent to friends and group members.",
    backendSupported: true,
    triggerSources: ["Gifts Transaction Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when sending gifts.",
  },
  active_days: {
    type: "active_days",
    label: "Total Active Days",
    description: "Counts distinct calendar days on which the user was active on Chatty.",
    backendSupported: true,
    triggerSources: ["Messaging & Activity Tracker"],
    evaluationMode: "daily_dedup",
    statusNote: "Live date-deduplicated daily engagement tracking active.",
  },
  streak_days: {
    type: "streak_days",
    label: "Consecutive Activity Streak",
    description: "Tracks consecutive calendar days of Chatty activity.",
    backendSupported: true,
    triggerSources: ["Messaging & Activity Tracker"],
    evaluationMode: "daily_dedup",
    statusNote: "Live consecutive daily streak tracking active on messaging and social actions.",
  },
  weekly_active_weeks: {
    type: "weekly_active_weeks",
    label: "Active Weeks",
    description: "Counts distinct calendar weeks with Chatty activity.",
    backendSupported: true,
    triggerSources: ["Messaging & Activity Tracker"],
    evaluationMode: "daily_dedup",
    statusNote: "Live weekly engagement tracking active.",
  },
  calls_completed: {
    type: "calls_completed",
    label: "Completed Calls",
    description: "Counts answered and completed voice or video calls.",
    backendSupported: true,
    triggerSources: ["Calling Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active on completed calls.",
  },
  voice_calls_completed: {
    type: "voice_calls_completed",
    label: "Voice Calls Completed",
    description: "Counts answered and completed audio calls.",
    backendSupported: true,
    triggerSources: ["Calling Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active on completed voice calls.",
  },
  video_calls_completed: {
    type: "video_calls_completed",
    label: "Video Calls Completed",
    description: "Counts answered and completed video calls.",
    backendSupported: true,
    triggerSources: ["Calling Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active on completed video calls.",
  },
  group_calls_completed: {
    type: "group_calls_completed",
    label: "Group Calls Completed",
    description: "Counts completed group voice or video calls.",
    backendSupported: true,
    triggerSources: ["Group Calling Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active on completed group calls.",
  },
  profile_completed: {
    type: "profile_completed",
    label: "Profile Basic Completion",
    description: "Unlocked when profile avatar, bio, and username are configured.",
    backendSupported: true,
    triggerSources: ["User Profile Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation verifies profile completeness on profile updates.",
  },
  profile_sections_completed: {
    type: "profile_sections_completed",
    label: "Profile Sections Completed",
    description: "Counts completed profile fields (avatar, username, bio, phone, gender, location, website, custom status).",
    backendSupported: true,
    triggerSources: ["User Profile Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation tracks completed profile sections.",
  },
  identity_verified: {
    type: "identity_verified",
    label: "Identity Verified",
    description: "Verified account email, profile, and two-factor authentication or official verification.",
    backendSupported: true,
    triggerSources: ["Auth & Account Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation evaluates verified account eligibility.",
  },
  two_factor_enabled: {
    type: "two_factor_enabled",
    label: "Two-Step Verification Enabled",
    description: "Unlocked when two-factor authentication (2FA) is enabled on your account.",
    backendSupported: true,
    triggerSources: ["Two-Factor Auth Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation unlocks when 2FA is activated.",
  },
  trusted_devices_count: {
    type: "trusted_devices_count",
    label: "Trusted E2EE Devices",
    description: "Counts active trusted E2EE devices linked to the account.",
    backendSupported: true,
    triggerSources: ["E2EE Device Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation tracks linked E2EE devices.",
  },
  privacy_configured: {
    type: "privacy_configured",
    label: "Privacy Preferences Configured",
    description: "Unlocked when user customizes account privacy settings.",
    backendSupported: true,
    triggerSources: ["Privacy Settings Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation unlocks when privacy preferences are saved.",
  },
  e2ee_backup_configured: {
    type: "e2ee_backup_configured",
    label: "Encrypted Backup Configured",
    description: "Unlocked when encrypted key backup is saved for E2EE recovery.",
    backendSupported: true,
    triggerSources: ["E2EE Service"],
    evaluationMode: "snapshot",
    statusNote: "Live automation unlocks when E2EE key backup is configured.",
  },
  account_age_days: {
    type: "account_age_days",
    label: "Account Tenure (Days)",
    description: "Counts days since account registration.",
    backendSupported: true,
    triggerSources: ["Account Reconciliation"],
    evaluationMode: "snapshot",
    statusNote: "Automatically evaluated against account creation date.",
  },
  early_registration: {
    type: "early_registration",
    label: "Early Registration Cohort",
    description: "Historical pioneer cohort recognition.",
    backendSupported: true,
    triggerSources: ["Account Reconciliation"],
    evaluationMode: "snapshot",
    statusNote: "Evaluated for pioneer cohort members or granted by admins.",
  },
  founding_member: {
    type: "founding_member",
    label: "Founding Member Cohort",
    description: "Recognizes founding community members.",
    backendSupported: false,
    triggerSources: ["Admin Governance Center"],
    evaluationMode: "manual_or_unwired",
    statusNote: "Awarded to founding members via cohort verification or admin grant.",
  },
  festival_special: {
    type: "festival_special",
    label: "Seasonal & Festival Event",
    description: "Limited-time participation during Chatty seasonal or festival events.",
    backendSupported: false,
    triggerSources: ["Event Campaigns", "Admin Governance Center"],
    evaluationMode: "manual_or_unwired",
    statusNote: "Awarded during active seasonal or festival campaigns.",
  },
  manual: {
    type: "manual",
    label: "Manual Administrative Grant",
    description: "Awarded exclusively by authorized Super Admins / Badge Admins.",
    backendSupported: true,
    triggerSources: ["Admin Governance Center"],
    evaluationMode: "manual",
    statusNote: "Manual-only badge. Automatic awarding is intentionally disabled.",
  },
});

export const SUPPORTED_CRITERIA_TYPES = Object.freeze(
  Object.keys(ACHIEVEMENT_RULE_DEFINITIONS),
);

export const AUTOMATABLE_CRITERIA_TYPES = Object.freeze(
  Object.values(ACHIEVEMENT_RULE_DEFINITIONS)
    .filter((r) => r.backendSupported && r.evaluationMode !== "manual")
    .map((r) => r.type),
);

export function normalizeCriteriaType(type) {
  if (!type) return "manual";
  const t = String(type).trim().toLowerCase();
  if (t === "admin_grant") return "manual";
  return t;
}

export function getRuleDefinition(type) {
  const normalized = normalizeCriteriaType(type);
  return (
    ACHIEVEMENT_RULE_DEFINITIONS[normalized] || {
      type: normalized,
      label: normalized,
      description: "Custom criterion type",
      backendSupported: false,
      triggerSources: [],
      evaluationMode: "unwired",
      statusNote:
        "Custom criterion type is not connected to a backend event emitter and requires manual awarding.",
    }
  );
}

const pluralize = (n, singular, plural) => (n === 1 ? singular : plural);

/**
 * Derives clear, non-technical requirement instructions and short unlock
 * condition strings from the badge criteria when no custom description exists.
 */
export function buildRequirementSummary(criteria = {}, fallbackDescription = "") {
  const type = normalizeCriteriaType(criteria?.type);
  const rawThreshold = Number(criteria?.threshold ?? 1);
  const target = Number.isFinite(rawThreshold) && rawThreshold >= 1 ? Math.floor(rawThreshold) : 1;
  const formattedTarget = target.toLocaleString("en-US");
  const rule = getRuleDefinition(type);

  let derivedDescription = "";
  let unlockCondition = "";

  switch (type) {
    case "messages_sent":
      derivedDescription =
        target === 1
          ? "Send your first direct or group message on Chatty."
          : `Send at least ${formattedTarget} direct or group ${pluralize(target, "message", "messages")} on Chatty.`;
      unlockCondition = `Send at least ${formattedTarget} ${pluralize(target, "message", "messages")}`;
      break;
    case "replies_sent":
      derivedDescription = `Send at least ${formattedTarget} contextual ${pluralize(target, "reply", "replies")} in direct or group conversations.`;
      unlockCondition = `Send at least ${formattedTarget} ${pluralize(target, "reply", "replies")}`;
      break;
    case "stickers_sent":
      derivedDescription = `Send at least ${formattedTarget} ${pluralize(target, "sticker", "stickers")} in direct or group chats.`;
      unlockCondition = `Send at least ${formattedTarget} ${pluralize(target, "sticker", "stickers")}`;
      break;
    case "stickers_installed":
      derivedDescription = `Install at least ${formattedTarget} sticker ${pluralize(target, "pack", "packs")} from the Sticker Marketplace.`;
      unlockCondition = `Install ${formattedTarget} sticker ${pluralize(target, "pack", "packs")}`;
      break;
    case "media_sent":
      derivedDescription = `Share ${formattedTarget} media or file ${pluralize(target, "attachment", "attachments")} in conversations.`;
      unlockCondition = `Share ${formattedTarget} media ${pluralize(target, "file", "files")}`;
      break;
    case "conversations_started":
      derivedDescription = `Start direct conversations with ${formattedTarget} different ${pluralize(target, "person", "people")}.`;
      unlockCondition = `Start ${formattedTarget} ${pluralize(target, "conversation", "conversations")}`;
      break;
    case "night_owl_nights":
      derivedDescription = `Send messages on ${formattedTarget} different late nights (10:00 PM – 5:00 AM).`;
      unlockCondition = `Chat on ${formattedTarget} late ${pluralize(target, "night", "nights")}`;
      break;
    case "contacts_count":
      derivedDescription =
        target === 1
          ? "Add your first accepted contact on Chatty."
          : `Connect with at least ${formattedTarget} accepted ${pluralize(target, "contact", "contacts")} on Chatty.`;
      unlockCondition = `Have ${formattedTarget} accepted ${pluralize(target, "contact", "contacts")}`;
      break;
    case "connection_requests_received":
      derivedDescription = `Receive ${formattedTarget} incoming connection ${pluralize(target, "request", "requests")}.`;
      unlockCondition = `Receive ${formattedTarget} connection ${pluralize(target, "request", "requests")}`;
      break;
    case "unique_users_interacted":
      derivedDescription = `Exchange messages with ${formattedTarget} different users on Chatty.`;
      unlockCondition = `Interact with ${formattedTarget} unique users`;
      break;
    case "groups_created":
      derivedDescription =
        target === 1
          ? "Create your first group conversation and invite members."
          : `Create and organize at least ${formattedTarget} group conversations.`;
      unlockCondition = `Create ${formattedTarget} ${pluralize(target, "group", "groups")}`;
      break;
    case "groups_joined":
      derivedDescription = `Join at least ${formattedTarget} group ${pluralize(target, "conversation", "conversations")}.`;
      unlockCondition = `Join ${formattedTarget} ${pluralize(target, "group", "groups")}`;
      break;
    case "groups_participated":
      derivedDescription = `Actively participate in ${formattedTarget} different group chats.`;
      unlockCondition = `Participate in ${formattedTarget} ${pluralize(target, "group", "groups")}`;
      break;
    case "group_messages_sent":
      derivedDescription = `Send ${formattedTarget} ${pluralize(target, "message", "messages")} in group conversations.`;
      unlockCondition = `Send ${formattedTarget} group ${pluralize(target, "message", "messages")}`;
      break;
    case "communities_joined":
      derivedDescription = `Join ${formattedTarget} public ${pluralize(target, "community", "communities")}.`;
      unlockCondition = `Join ${formattedTarget} ${pluralize(target, "community", "communities")}`;
      break;
    case "communities_created":
      derivedDescription = `Create and manage ${formattedTarget} public ${pluralize(target, "community", "communities")}.`;
      unlockCondition = `Create ${formattedTarget} ${pluralize(target, "community", "communities")}`;
      break;
    case "community_contributions":
      derivedDescription = `Make ${formattedTarget} active ${pluralize(target, "contribution", "contributions")} in public communities.`;
      unlockCondition = `Reach ${formattedTarget} community contributions`;
      break;
    case "stories_published":
      derivedDescription =
        target === 1
          ? "Publish your first story on Chatty."
          : `Publish at least ${formattedTarget} ${pluralize(target, "story", "stories")} to share moments with your network.`;
      unlockCondition = `Publish ${formattedTarget} ${pluralize(target, "story", "stories")}`;
      break;
    case "story_views_received":
      derivedDescription = `Receive ${formattedTarget} total unique ${pluralize(target, "view", "views")} across your stories.`;
      unlockCondition = `Receive ${formattedTarget} story ${pluralize(target, "view", "views")}`;
      break;
    case "gifts_sent":
      derivedDescription = `Send at least ${formattedTarget} virtual ${pluralize(target, "gift", "gifts")} to friends or group members.`;
      unlockCondition = `Send ${formattedTarget} virtual ${pluralize(target, "gift", "gifts")}`;
      break;
    case "active_days":
      derivedDescription = `Be active on Chatty on ${formattedTarget} separate ${pluralize(target, "day", "days")}.`;
      unlockCondition = `Be active for ${formattedTarget} ${pluralize(target, "day", "days")}`;
      break;
    case "streak_days":
      derivedDescription = `Maintain a ${formattedTarget}-day consecutive active messaging streak on Chatty.`;
      unlockCondition = `Reach a ${formattedTarget}-day activity streak`;
      break;
    case "weekly_active_weeks":
      derivedDescription = `Maintain activity across ${formattedTarget} different ${pluralize(target, "week", "weeks")}.`;
      unlockCondition = `Stay active for ${formattedTarget} ${pluralize(target, "week", "weeks")}`;
      break;
    case "calls_completed":
      derivedDescription =
        target === 1
          ? "Complete your first voice or video call on Chatty."
          : `Complete ${formattedTarget} successful voice or video ${pluralize(target, "call", "calls")}.`;
      unlockCondition = `Complete ${formattedTarget} ${pluralize(target, "call", "calls")}`;
      break;
    case "voice_calls_completed":
      derivedDescription = `Complete ${formattedTarget} successful voice ${pluralize(target, "call", "calls")}.`;
      unlockCondition = `Complete ${formattedTarget} voice ${pluralize(target, "call", "calls")}`;
      break;
    case "video_calls_completed":
      derivedDescription = `Complete ${formattedTarget} successful video ${pluralize(target, "call", "calls")}.`;
      unlockCondition = `Complete ${formattedTarget} video ${pluralize(target, "call", "calls")}`;
      break;
    case "group_calls_completed":
      derivedDescription = `Complete ${formattedTarget} group voice or video ${pluralize(target, "call", "calls")}.`;
      unlockCondition = `Complete ${formattedTarget} group ${pluralize(target, "call", "calls")}`;
      break;
    case "profile_completed":
      derivedDescription = "Add a profile photo, username, and bio to establish your identity.";
      unlockCondition = "Complete essential profile details";
      break;
    case "profile_sections_completed":
      derivedDescription = `Complete at least ${formattedTarget} sections of your Chatty profile.`;
      unlockCondition = `Complete ${formattedTarget} profile sections`;
      break;
    case "identity_verified":
      derivedDescription = "Secure and verify your Chatty account identity.";
      unlockCondition = "Complete account verification";
      break;
    case "two_factor_enabled":
      derivedDescription = "Enable two-step verification (2FA) to protect your account.";
      unlockCondition = "Enable two-step verification";
      break;
    case "trusted_devices_count":
      derivedDescription = `Link and maintain at least ${formattedTarget} trusted encrypted ${pluralize(target, "device", "devices")}.`;
      unlockCondition = `Maintain ${formattedTarget} trusted ${pluralize(target, "device", "devices")}`;
      break;
    case "privacy_configured":
      derivedDescription = "Customize your Chatty privacy and visibility preferences.";
      unlockCondition = "Configure privacy preferences";
      break;
    case "e2ee_backup_configured":
      derivedDescription = "Set up an encrypted key backup for your E2EE chats.";
      unlockCondition = "Configure E2EE key backup";
      break;
    case "account_age_days":
      derivedDescription = `Remain a Chatty member for ${formattedTarget} ${pluralize(target, "day", "days")}.`;
      unlockCondition = `Reach ${formattedTarget} days as a member`;
      break;
    case "early_registration":
      derivedDescription = "Joined Chatty during the early registration pioneer phase.";
      unlockCondition = "Early registration member";
      break;
    case "founding_member":
      derivedDescription = "Recognized as a Founding Member of the Chatty platform.";
      unlockCondition = "Founding cohort membership";
      break;
    case "festival_special":
      derivedDescription = "Participated in a special seasonal or festival event on Chatty.";
      unlockCondition = "Seasonal festival campaign";
      break;
    case "manual":
      derivedDescription = "Awarded manually by Chatty administrators for verified eligibility or special contribution.";
      unlockCondition = "Manual admin review & approval";
      break;
    default:
      derivedDescription =
        (typeof fallbackDescription === "string" && fallbackDescription.trim()) ||
        `Complete at least ${formattedTarget} in ${rule.label}.`;
      unlockCondition = `Reach ${formattedTarget} in ${rule.label}`;
      break;
  }

  const explicitDesc =
    typeof criteria?.description === "string" ? criteria.description.trim() : "";

  return {
    type,
    threshold: target,
    label: rule.label,
    description: explicitDesc || derivedDescription,
    unlockCondition,
  };
}

/**
 * Attaches normalized requirement, reward, points, and optional user progress metadata
 * onto a badge payload without removing any existing fields.
 */
export function enrichBadgePayload(badge, progressInfo = null) {
  if (!badge || typeof badge !== "object") return badge;
  const reqSummary = buildRequirementSummary(badge.criteria, badge.description);
  const coins = Number(badge.rewards?.coins || 0);
  const profileTitle = typeof badge.rewards?.title === "string" ? badge.rewards.title.trim() : "";
  const rarityKey = String(badge.rarity || "common").toLowerCase();
  const points =
    typeof badge.points === "number" && Number.isFinite(badge.points) && badge.points >= 0
      ? badge.points
      : RARITY_POINTS[rarityKey] ?? 10;

  const base = {
    ...badge,
    points,
    achievementPoints: points,
    criteria: {
      ...(badge.criteria || {}),
      type: reqSummary.type,
      threshold: reqSummary.threshold,
      description: reqSummary.description,
    },
    requirementDescription: reqSummary.description,
    requirementType: reqSummary.type,
    requirementLabel: reqSummary.label,
    requirementTarget: reqSummary.threshold,
    unlockCondition: reqSummary.unlockCondition,
    reward: coins,
    profileTitle,
  };

  if (!progressInfo) {
    return base;
  }

  const isUnlocked = Boolean(progressInfo.isUnlocked);
  const targetProgress = Math.max(1, Number(progressInfo.targetProgress ?? reqSummary.threshold) || 1);
  const currentProgress = isUnlocked
    ? targetProgress
    : Math.min(targetProgress, Math.max(0, Number(progressInfo.currentProgress || 0)));
  const remainingProgress = Math.max(0, targetProgress - currentProgress);
  const completionPercentage = isUnlocked
    ? 100
    : Math.min(100, Math.round((currentProgress / targetProgress) * 100));

  return {
    ...base,
    isUnlocked,
    unlockedAt: progressInfo.unlockedAt || null,
    isFeatured: Boolean(progressInfo.isFeatured),
    currentProgress,
    targetProgress,
    remainingProgress,
    completionPercentage,
    percentage: completionPercentage,
  };
}
