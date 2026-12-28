import { applicationDefault, getApps, initializeApp } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getAuth } from "firebase-admin/auth";
import config from "../firebase-applet-config.json";

export const isEmulatorDatabaseEnabled = () =>
  process.env.VITE_LOCAL_TEST_MODE === "true" ||
  !!process.env.FIRESTORE_EMULATOR_HOST;

export const isServerDatabaseEnabled = () =>
  isEmulatorDatabaseEnabled() || process.env.ENABLE_SERVER_AUTH === "true";

export function serverApp() {
  const local = isEmulatorDatabaseEnabled();
  if (local) {
    process.env.FIRESTORE_EMULATOR_HOST =
      process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8087";
    process.env.FIREBASE_AUTH_EMULATOR_HOST =
      process.env.FIREBASE_AUTH_EMULATOR_HOST || "127.0.0.1:9099";
  }
  const privileged = !local && isServerDatabaseEnabled();
  const name = local ? "trusted-demo-server" : privileged ? "trusted-server" : "firebase-token-verifier";
  return (
    getApps().find((a) => a.name === name) ||
    initializeApp(
      {
        projectId: local ? "demo-espacios" : config.projectId,
        ...(privileged ? { credential: applicationDefault() } : {}),
      },
      name,
    )
  );
}

let database: Firestore | undefined;
export function getServerDatabase(): Firestore {
  if (!isServerDatabaseEnabled()) {
    throw new Error(
      "El acceso del servidor a Firestore está desactivado.",
    );
  }
  if (!database) {
    database = getFirestore(serverApp(), isEmulatorDatabaseEnabled() ? "(default)" : config.firestoreDatabaseId);
    database.settings({ ignoreUndefinedProperties: true });
  }
  return database;
}

/** Verifies Firebase ID tokens using projectId only (no IAM required). */
export const serverAuth = () => getAuth(serverApp());
