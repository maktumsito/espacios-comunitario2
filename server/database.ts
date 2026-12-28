import { getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import config from "../firebase-applet-config.json";

const usesEmulator = () =>
  process.env.VITE_LOCAL_TEST_MODE === "true" ||
  !!process.env.FIRESTORE_EMULATOR_HOST;

// On Google-hosted Starter Tier projects, the preview server service account
// has no IAM permissions for Firestore Admin SDK. Only local emulator mode
// enables server-side Firestore; production/preview uses the Client SDK with
// hardened firestore.rules, while serverAuth().verifyIdToken() remains active.
export const isServerFirestoreEnabled = () => usesEmulator();

export function serverApp() {
  const local = usesEmulator();
  if (local) {
    process.env.FIRESTORE_EMULATOR_HOST =
      process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8087";
    process.env.FIREBASE_AUTH_EMULATOR_HOST =
      process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
  }
  const name = local ? "trusted-demo-server" : "trusted-server";
  return (
    getApps().find((a) => a.name === name) ||
    initializeApp(
      { projectId: local ? "demo-espacios" : config.projectId },
      name,
    )
  );
}

let database: Firestore | undefined;
export function getServerDatabase(): Firestore {
  if (!isServerFirestoreEnabled()) {
    throw new Error(
      "Firestore Admin SDK is disabled on Starter Tier projects. Use the client Firebase SDK with firestore.rules.",
    );
  }
  if (!database) {
    database = getFirestore(serverApp(), "(default)");
    database.settings({ ignoreUndefinedProperties: true });
  }
  return database;
}
export const serverAuth = () => getAuth(serverApp());
