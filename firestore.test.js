const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const FEMALE_UID = "sara_female_01";
const MALE_UID = "amir_male_02";
const STRANGER_UID = "stranger_03";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function pastDate(msAgo = 2000) {
  return new Date(Date.now() - msAgo);
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

test("Unauthenticated user: denied across all collections", async () => {
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("users").doc(FEMALE_UID).get());
  await assertFails(unauthDb.collection("pairingCodes").doc("FL4K92").get());
  await assertFails(unauthDb.collection("partnerConnections").get());
});

test("User profile: owner can create & update; cross-user and shadow fields denied", async () => {
  const saraDb = testEnv.authenticatedContext(FEMALE_UID).firestore();
  const strangerDb = testEnv.authenticatedContext(STRANGER_UID).firestore();
  const now = pastDate(5000);

  await assertSucceeds(
    saraDb.collection("users").doc(FEMALE_UID).set({
      userId: FEMALE_UID,
      displayName: "سارا",
      role: "FEMALE",
      age: 26,
      lastPeriodStartEpochDay: 20400,
      cycleLengthDays: 28,
      periodDurationDays: 5,
      sharePhase: true,
      shareNextPeriod: true,
      shareFertility: false,
      shareSymptoms: false,
      onboardingCompleted: true,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Partial update succeeds while preserving createdAt
  await assertSucceeds(
    saraDb.collection("users").doc(FEMALE_UID).update({
      cycleLengthDays: 29,
      updatedAt: pastDate(1000),
    })
  );

  // Shadow field rejected
  await assertFails(
    saraDb.collection("users").doc(FEMALE_UID).update({
      isAdmin: true,
      updatedAt: pastDate(500),
    })
  );

  // Immutable createdAt change rejected
  await assertFails(
    saraDb.collection("users").doc(FEMALE_UID).update({
      createdAt: pastDate(500),
      updatedAt: pastDate(500),
    })
  );

  // Stranger cannot read or write Sara's profile
  await assertFails(strangerDb.collection("users").doc(FEMALE_UID).get());
  await assertFails(strangerDb.collection("users").get());
});

test("PeriodLogs & DailyLogs: owner CRUD succeeds; cross-user denied", async () => {
  const saraDb = testEnv.authenticatedContext(FEMALE_UID).firestore();
  const maleDb = testEnv.authenticatedContext(MALE_UID).firestore();
  const now = pastDate(5000);

  await assertSucceeds(
    saraDb.collection("users").doc(FEMALE_UID).collection("periodLogs").doc("p_20400").set({
      userId: FEMALE_UID,
      startEpochDay: 20400,
      endEpochDay: 20404,
      durationDays: 5,
      intensity: "MEDIUM",
      note: "روز اول آرامش‌بخش",
      createdAt: now,
      updatedAt: now,
    })
  );

  await assertSucceeds(
    saraDb.collection("users").doc(FEMALE_UID).collection("periodLogs").get()
  );

  await assertSucceeds(
    saraDb.collection("users").doc(FEMALE_UID).collection("dailyLogs").doc("day_20400").set({
      userId: FEMALE_UID,
      epochDay: 20400,
      mood: "CALM",
      symptoms: ["خستگی"],
      note: "دمنوش بابونه",
      createdAt: now,
      updatedAt: now,
    })
  );

  await assertSucceeds(
    saraDb.collection("users").doc(FEMALE_UID).collection("dailyLogs").get()
  );

  // Male partner cannot directly access Sara's private logs
  await assertFails(
    maleDb.collection("users").doc(FEMALE_UID).collection("periodLogs").get()
  );
  await assertFails(
    maleDb.collection("users").doc(FEMALE_UID).collection("dailyLogs").get()
  );
});

test("Partner pairing, approval, consented sync, daily messages, and terminal disconnect", async () => {
  const saraDb = testEnv.authenticatedContext(FEMALE_UID).firestore();
  const amirDb = testEnv.authenticatedContext(MALE_UID).firestore();
  const strangerDb = testEnv.authenticatedContext(STRANGER_UID).firestore();
  const now = pastDate(10000);

  // 1. Female creates pairing code
  await assertSucceeds(
    saraDb.collection("pairingCodes").doc("FL4K92").set({
      code: "FL4K92",
      femaleUserId: FEMALE_UID,
      femaleDisplayName: "سارا",
      active: true,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Listing pairingCodes is strictly blocked
  await assertFails(amirDb.collection("pairingCodes").get());

  // Exact lookup by code succeeds
  await assertSucceeds(amirDb.collection("pairingCodes").doc("FL4K92").get());

  // 2. Male requests connection with valid pairing code
  const connId = `${FEMALE_UID}_${MALE_UID}`;
  await assertSucceeds(
    amirDb.collection("partnerConnections").doc(connId).set({
      femaleUserId: FEMALE_UID,
      maleUserId: MALE_UID,
      memberUids: [FEMALE_UID, MALE_UID],
      pairingCode: "FL4K92",
      femaleDisplayName: "سارا",
      maleDisplayName: "امیر",
      status: "PENDING",
      sharePhase: false,
      shareNextPeriod: false,
      shareFertility: false,
      sharedCycleDay: 0,
      sharedPhase: "",
      sharedNextPeriodEpochDay: 0,
      sharedCycleLength: 28,
      sharedPeriodDuration: 5,
      sharedLastPeriodEpochDay: 0,
      createdAt: now,
      updatedAt: now,
    })
  );

  // Male CANNOT approve his own request
  await assertFails(
    amirDb.collection("partnerConnections").doc(connId).update({
      status: "APPROVED",
      updatedAt: pastDate(4000),
    })
  );

  // Messages CANNOT be sent while PENDING
  await assertFails(
    amirDb.collection("partnerConnections").doc(connId).collection("messages").doc(`${MALE_UID}_20400`).set({
      connectionId: connId,
      senderId: MALE_UID,
      recipientId: FEMALE_UID,
      memberUids: [MALE_UID, FEMALE_UID],
      senderRole: "MALE",
      senderName: "امیر",
      messageText: "حواسم بهت هست ❤️",
      moodKey: "CARE",
      epochDay: 20400,
      readByRecipient: false,
      createdAt: pastDate(3000),
      updatedAt: pastDate(3000),
    })
  );

  // 3. Female approves connection and shares consented cycle summary
  await assertSucceeds(
    saraDb.collection("partnerConnections").doc(connId).update({
      status: "APPROVED",
      sharePhase: true,
      shareNextPeriod: true,
      shareFertility: false,
      sharedCycleDay: 4,
      sharedPhase: "MENSTRUAL",
      sharedNextPeriodEpochDay: 20428,
      sharedCycleLength: 28,
      sharedPeriodDuration: 5,
      sharedLastPeriodEpochDay: 20400,
      updatedAt: pastDate(2500),
    })
  );

  // Scoped member query succeeds; unfiltered query fails; stranger denied
  await assertSucceeds(
    amirDb.collection("partnerConnections").where("memberUids", "array-contains", MALE_UID).get()
  );
  await assertFails(amirDb.collection("partnerConnections").get());
  await assertFails(strangerDb.collection("partnerConnections").doc(connId).get());

  // 4. Male sends 1 daily supportive message after APPROVED
  const msgDocId = `${MALE_UID}_20400`;
  await assertSucceeds(
    amirDb.collection("partnerConnections").doc(connId).collection("messages").doc(msgDocId).set({
      connectionId: connId,
      senderId: MALE_UID,
      recipientId: FEMALE_UID,
      memberUids: [MALE_UID, FEMALE_UID],
      senderRole: "MALE",
      senderName: "امیر",
      messageText: "حواسم بهت هست ❤️",
      moodKey: "CARE",
      epochDay: 20400,
      readByRecipient: false,
      createdAt: pastDate(2000),
      updatedAt: pastDate(2000),
    })
  );

  // Recipient (Sara) can list scoped messages and mark as read
  await assertSucceeds(
    saraDb.collection("partnerConnections").doc(connId).collection("messages")
      .where("memberUids", "array-contains", FEMALE_UID).get()
  );
  await assertSucceeds(
    saraDb.collection("partnerConnections").doc(connId).collection("messages").doc(msgDocId).update({
      readByRecipient: true,
      updatedAt: pastDate(1000),
    })
  );

  // Sender cannot edit message text
  await assertFails(
    amirDb.collection("partnerConnections").doc(connId).collection("messages").doc(msgDocId).update({
      messageText: "پیام تغییر یافته",
      updatedAt: pastDate(500),
    })
  );

  // 5. Female disconnects -> terminal state locks further updates
  await assertSucceeds(
    saraDb.collection("partnerConnections").doc(connId).update({
      status: "DISCONNECTED",
      updatedAt: pastDate(500),
    })
  );
  await assertFails(
    saraDb.collection("partnerConnections").doc(connId).update({
      status: "APPROVED",
      updatedAt: pastDate(100),
    })
  );
});
