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
  stories_published: {
    type: "stories_published",
    label: "Stories Published",
    description: "Counts visual stories published by the user.",
    backendSupported: true,
    triggerSources: ["Stories Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when publishing stories.",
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
  gifts_sent: {
    type: "gifts_sent",
    label: "Virtual Gifts Sent",
    description: "Counts virtual gifts sent to friends and group members.",
    backendSupported: true,
    triggerSources: ["Gifts Transaction Service"],
    evaluationMode: "incremental",
    statusNote: "Live event-driven automation active when sending gifts.",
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
  streak_days: {
    type: "streak_days",
    label: "Activity Streak Days",
    description: "Tracks consecutive days of messaging activity.",
    backendSupported: false,
    triggerSources: [],
    evaluationMode: "manual_or_unwired",
    statusNote: "No automated daily streak scheduler is currently wired in the backend; awards must be granted manually or via future scheduler integration.",
  },
  early_registration: {
    type: "early_registration",
    label: "Early Registration Cohort",
    description: "Historical pioneer cohort recognition.",
    backendSupported: false,
    triggerSources: [],
    evaluationMode: "manual_or_unwired",
    statusNote: "Historical cohort criterion without an automated live trigger; grant manually when eligible.",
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
