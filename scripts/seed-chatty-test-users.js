import "../src/config/env.config.js";
import mongoose from "mongoose";
import User from "../src/modules/users/models/users.model.js";
import Contact, { isMutualContact } from "../src/modules/contacts/models/contact.model.js";
import * as contactService from "../src/modules/contacts/services/contact.service.js";
import Message from "../src/modules/messaging/models/message.model.js";
import Group from "../src/modules/groups/models/group.model.js";
import GroupMessage from "../src/modules/groups/models/group-message.model.js";
import Call from "../src/modules/calling/models/call.model.js";
import Story from "../src/modules/stories/models/story.model.js";
import Notification, { NOTIFICATION_CATEGORIES, NOTIFICATION_TYPES } from "../src/modules/notifications/models/notification.model.js";

const MARK = "chatty-seed-test-users-v1";
const PARI_EMAIL = "pari@gmail.com";
const EMAILS = Array.from({ length: 30 }, (_, i) => `chatty.test${String(i + 1).padStart(2, "0")}@example.com`);
const AVATAR_IDS = [237,238,239,240,241,242,243,244,247,248,249,250,251,252,253,254,255,256,257,258,259,260,261,269,263,264,265,266,267,268];
const PEOPLE = [
  ["Aarav","Shah"],["Maya","Kapoor"],["Rohan","Mehta"],["Anika","Rao"],["Kabir","Malhotra"],
  ["Isha","Nair"],["Vihaan","Joshi"],["Sara","Khanna"],["Arjun","Desai"],["Diya","Bose"],
  ["Reyansh","Sethi"],["Tara","Iyer"],["Advik","Gill"],["Myra","Chopra"],["Ibrahim","Khan"],
  ["Aanya","Patel"],["Neil","Verma"],["Kiara","Singh"],["Dev","Reddy"],["Zoya","Ansari"],
  ["Samar","Bhatia"],["Navya","Menon"],["Ayaan","Das"],["Riya","Saxena"],["Dhruv","Pillai"],
  ["Meera","Sood"],["Yash","Kulkarni"],["Ira","Mukherjee"],["Kian","Oberoi"],["Aditi","Rana"],
];
const PREFIX = `${MARK}:`;
const manifest = () => mongoose.connection.collection("chattySeedManifests");
const isCleanup = process.argv.includes("--cleanup");
const isDryRun = process.argv.includes("--dry-run");

function assertSafeRun() {
  if (!process.argv.includes("--confirm-non-production")) throw new Error("Refusing database access without --confirm-non-production.");
  if (!['development', 'test'].includes(process.env.NODE_ENV)) throw new Error("NODE_ENV must be development or test.");
  if (!process.env.MONGO_URI || !process.env.MONGO_DB) throw new Error("MONGO_URI and MONGO_DB must be configured.");
  if (!isCleanup && !isDryRun && !process.env.CHATTY_TEST_USER_PASSWORD) throw new Error("Set CHATTY_TEST_USER_PASSWORD in server/.env before seeding.");
}

const avatarUrl = (id) => `https://picsum.photos/id/${id}/480/480`;
async function validateAvatars() {
  const urls = AVATAR_IDS.map(avatarUrl);
  for (let i = 0; i < urls.length; i += 5) {
    await Promise.all(urls.slice(i, i + 5).map(async (url) => {
      let lastError;
      for (let attempt = 1; attempt <= 3; attempt++) {
        try {
          const response = await fetch(url, { method: "GET", signal: AbortSignal.timeout(15000), redirect: "follow" });
          const isImage = response.headers.get("content-type")?.startsWith("image/");
          await response.body?.cancel();
          if (response.ok && isImage) return;
          if (response.status < 500 && response.status !== 429) throw new Error(`HTTP ${response.status}`);
          lastError = new Error(`HTTP ${response.status}`);
        } catch (error) {
          lastError = error;
          if (/^HTTP 4\d\d/.test(error.message)) break;
        }
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, attempt * 700));
      }
      throw new Error(`Avatar validation failed for Picsum ID ${url.match(/\/id\/(\d+)/)?.[1] ?? "unknown"} (${lastError?.message ?? "network error"}).`);
    }));
  }
  return urls.length;
}

function profile(i) {
  const n = String(i + 1).padStart(2, "0");
  const [first, last] = PEOPLE[i];
  return {
    email: EMAILS[i], username: `chattytest${n}`, fullName: `${first} ${last}`,
    phone: `+120255501${String(i + 1).padStart(2, "0")}`,
    bio: `Chatty test profile ${n} · ${MARK}`,
    avatar: { url: avatarUrl(AVATAR_IDS[i]) },
    status: "active", timezone: "Asia/Kolkata", location: ["Mumbai","Delhi","Bengaluru","Pune","Chandigarh"][i % 5],
    gender: ["Male","Female","Other"][i % 3],
  };
}

async function seed() {
  const password = process.env.CHATTY_TEST_USER_PASSWORD;
  const pari = await User.findOne({ email: PARI_EMAIL }).select("+blockedUsers");
  if (!pari) throw new Error(`${PARI_EMAIL} was not found in the configured test database.`);
  if (pari.status !== "active") throw new Error("The target account must be active.");

  const accounts = [];
  const existingManifest = await manifest().findOne({ _id: MARK }) || { createdUserIds: [], createdContactKeys: [] };
  for (let i = 0; i < 30; i++) {
    const data = profile(i);
    let user = await User.findOne({ email: data.email }).select("+blockedUsers");
    if (user && (user.bio !== data.bio || user.username !== data.username)) throw new Error(`Refusing to overwrite unrelated account ${data.email}.`);
    if (user && (pari.blockedUsers || []).some((id) => String(id) === String(user._id)) || user && (user.blockedUsers || []).some((id) => String(id) === String(pari._id))) throw new Error(`A block relationship prevents connecting ${data.email}.`);
    if (!user) {
      user = await User.create({ ...data, password });
      existingManifest.createdUserIds.push(String(user._id));
      await manifest().updateOne({ _id: MARK }, { $set: { createdUserIds: existingManifest.createdUserIds, createdContactKeys: existingManifest.createdContactKeys } }, { upsert: true });
    }
    else await User.updateOne({ _id: user._id }, { $set: { fullName: data.fullName, phone: data.phone, bio: data.bio, avatar: data.avatar, status: "active", timezone: data.timezone, location: data.location, gender: data.gender } });
    accounts.push(user);
  }

  for (const user of accounts) {
    const hadForward = await Contact.exists({ ownerId: pari._id, contactId: user._id });
    const hadReverse = await Contact.exists({ ownerId: user._id, contactId: pari._id });
    await contactService.addContact(pari._id, user._id, user.fullName);
    await contactService.addContact(user._id, pari._id, "Pari");
    if (!hadForward) existingManifest.createdContactKeys.push(`${pari._id}:${user._id}`);
    if (!hadReverse) existingManifest.createdContactKeys.push(`${user._id}:${pari._id}`);
    if (!hadForward || !hadReverse) await manifest().updateOne({ _id: MARK }, { $set: { createdUserIds: existingManifest.createdUserIds, createdContactKeys: existingManifest.createdContactKeys } }, { upsert: true });
    if (!(await isMutualContact(pari._id, user._id))) throw new Error(`Contact verification failed for ${user.email}.`);
  }

  // Each account gets a deterministic two-message direct conversation with pari.
  for (let i = 0; i < accounts.length; i++) {
    const user = accounts[i];
    const n = String(i + 1).padStart(2, "0");
    const now = Date.now() - (30 - i) * 60_000;
    for (const doc of [
      { senderId: user._id, receiverId: pari._id, text: `Hi Pari! I’m ${user.fullName}. Nice to connect.`, status: "sent", clientId: `${PREFIX}dm:${n}:incoming` },
      { senderId: pari._id, receiverId: user._id, text: `Hi ${user.fullName}, welcome to my contacts!`, status: "seen", seenAt: new Date(now + 30_000), deliveredAt: new Date(now + 20_000), clientId: `${PREFIX}dm:${n}:reply` },
    ]) await Message.updateOne({ senderId: doc.senderId, clientId: doc.clientId }, { $setOnInsert: { ...doc, createdAt: new Date(now) } }, { upsert: true });
  }

  const groupSpecs = [
    ["Weekend Explorers", "Weekend plans and local discoveries."],
    ["Chai & Check-ins", "A friendly space for everyday updates."],
    ["Photo Walk Crew", "Sharing moments from our photo walks."],
  ];
  const groups = [];
  for (let g = 0; g < groupSpecs.length; g++) {
    const [name, desc] = groupSpecs[g];
    const marker = `${MARK}:group:${g + 1}`;
    let group = await Group.findOne({ name });
    if (group && !group.description?.includes(marker)) throw new Error(`A group named "${name}" already exists and is not seed-owned.`);
    if (!group) {
      const members = [pari, ...accounts.slice(g * 10, g * 10 + 10)];
      group = await Group.create({ name, description: `${desc} [${marker}]`, owner: pari._id, groupType: "private", visibility: "private", members: members.map((u, idx) => ({ userId: u._id, role: idx === 0 ? "admin" : "member" })) });
    }
    groups.push(group);
  }
  for (let g = 0; g < groups.length; g++) {
    const contributors = [pari, ...accounts.slice(g * 10, g * 10 + 10)];
    for (let j = 0; j < 3; j++) {
      const sender = contributors[(j + 1) % contributors.length];
      const clientId = `${PREFIX}group:${g + 1}:${j + 1}`;
      await GroupMessage.updateOne({ groupId: groups[g]._id, senderId: sender._id, clientId }, { $setOnInsert: { groupId: groups[g]._id, senderId: sender._id, clientId, text: ["Anyone free this weekend?", "That sounds great!", "I’ll share a few photos soon."][j], readBy: [pari._id], createdAt: new Date(Date.now() - (g * 3 + j + 1) * 3600_000) } }, { upsert: true });
    }
  }

  const callStatuses = ["completed", "missed", "completed", "rejected", "completed", "missed"];
  for (let i = 0; i < callStatuses.length; i++) {
    const id = `${PREFIX}call:${i + 1}`;
    const startedAt = new Date(Date.now() - (i + 1) * 86400_000);
    await Call.updateOne({ callId: id }, { $setOnInsert: { callId: id, callerId: i % 2 ? accounts[i]._id : pari._id, receiverId: i % 2 ? pari._id : accounts[i]._id, type: i % 2 ? "video" : "audio", status: callStatuses[i], startedAt, endedAt: new Date(startedAt.getTime() + 120_000), duration: callStatuses[i] === "completed" ? 120 : 0, endReason: callStatuses[i] === "missed" ? "no_answer" : "test_seed" } }, { upsert: true });
  }

  for (let i = 0; i < 3; i++) {
    const user = accounts[i];
    const caption = `${PREFIX}:story:${i + 1}`;
    await Story.updateOne({ userId: user._id, caption }, { $setOnInsert: { userId: user._id, mediaType: "text", textContent: ["A little joy in the everyday.", "Hello from a sunny afternoon.", "Collecting good moments."][i], caption, privacy: "contacts", expiresAt: new Date(Date.now() + 23 * 3600_000) } }, { upsert: true });
  }

  const notices = [
    [accounts[0], NOTIFICATION_CATEGORIES.CONTACT, NOTIFICATION_TYPES.CONTACT_ADDED, "New contact", "A new test contact was added."],
    [accounts[1], NOTIFICATION_CATEGORIES.MESSAGE, NOTIFICATION_TYPES.MESSAGE_RECEIVED, "New message", "You have a new test message."],
    [accounts[2], NOTIFICATION_CATEGORIES.GROUP, NOTIFICATION_TYPES.GROUP_MESSAGE_RECEIVED, "Group update", "There is a new message in a test group."],
    [accounts[3], NOTIFICATION_CATEGORIES.CALL, NOTIFICATION_TYPES.CALL_MISSED_VOICE, "Missed call", "You missed a test call."],
    [accounts[4], NOTIFICATION_CATEGORIES.STORY, NOTIFICATION_TYPES.STORY_FAVORITE_POSTED, "Story update", "A test contact shared a story."],
  ];
  for (let i = 0; i < notices.length; i++) {
    const [sender, category, type, title, body] = notices[i];
    await Notification.updateOne({ dedupKey: `${PREFIX}notification:${i + 1}` }, { $setOnInsert: { recipientId: pari._id, senderId: sender._id, category, type, title, body, dedupKey: `${PREFIX}notification:${i + 1}`, data: {}, deliveryStatus: "sent" } }, { upsert: true });
  }
  console.log(`Seed complete: ${accounts.length} test users; ${await Contact.countDocuments({ ownerId: pari._id, contactId: { $in: accounts.map((u) => u._id) } })} contacts; 3 groups; 6 calls; 3 stories; 5 notifications.`);
}

async function cleanup() {
  const seedManifest = await manifest().findOne({ _id: MARK });
  const ids = (seedManifest?.createdUserIds || []).map((id) => new mongoose.Types.ObjectId(id));
  const contactKeys = seedManifest?.createdContactKeys || [];
  if (!seedManifest && !await Group.exists({ description: new RegExp(`^${MARK}:group:`) })) { console.log("No seed-owned records found; nothing to clean."); return; }
  const groups = await Group.find({ description: new RegExp(`^${MARK}:group:`) }).select("_id");
  const groupIds = groups.map((g) => g._id);
  const results = await Promise.all([
    ...contactKeys.map((key) => { const [ownerId, contactId] = key.split(":"); return Contact.deleteOne({ ownerId: new mongoose.Types.ObjectId(ownerId), contactId: new mongoose.Types.ObjectId(contactId) }); }),
    Message.deleteMany({ clientId: new RegExp(`^${MARK}:dm:`) }),
    GroupMessage.deleteMany({ clientId: new RegExp(`^${MARK}:group:`) }),
    Group.deleteMany({ _id: { $in: groupIds } }),
    Call.deleteMany({ callId: new RegExp(`^${MARK}:call:`) }),
    Story.deleteMany({ caption: new RegExp(`^${MARK}::story:`) }),
    Notification.deleteMany({ dedupKey: new RegExp(`^${MARK}:notification:`) }),
    ...(ids.length ? [User.deleteMany({ _id: { $in: ids } })] : []),
  ]);
  await manifest().deleteOne({ _id: MARK });
  console.log(`Cleanup complete. Deleted ${results.reduce((sum, r) => sum + r.deletedCount, 0)} seed-owned records across ${results.length} operations.`);
}

async function main() {
  assertSafeRun();
  if (isCleanup && isDryRun) throw new Error("Choose either --cleanup or --dry-run.");
  if (!isCleanup) {
    const count = await validateAvatars();
    console.log(`Validated ${count} unique avatar image URLs.`);
  }
  await mongoose.connect(process.env.MONGO_URI, { dbName: process.env.MONGO_DB });
  try {
    if (isDryRun) {
      const exists = await User.exists({ email: PARI_EMAIL });
      console.log(`Dry run ready. Target account ${exists ? "exists" : "is missing"}; no records were changed.`);
    } else if (isCleanup) await cleanup();
    else await seed();
  } finally { await mongoose.disconnect(); }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
