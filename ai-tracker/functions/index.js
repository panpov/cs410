import { initializeApp, getApps } from "firebase-admin/app";
import { getDatabase } from "firebase-admin/database";
import { onRequest } from "firebase-functions/v2/https";
import { DEBUG_ECHO_IP } from "./network.js";
import { handleSubmit } from "./submit.js";

const DATABASE_URL = "https://ai-traffic-app-d5404-default-rtdb.firebaseio.com";

function transact(installId, update) {
  if (!getApps().length) initializeApp({ databaseURL: DATABASE_URL });
  return getDatabase().ref("submissions/" + installId).transaction(update);
}

// us-east1 is the nearest Google region to Hamilton. cors is off because the
// extension calls this with a host permission, not from a web page.
export const submit = onRequest(
  {
    region: "us-east1",
    maxInstances: 5,
    cors: false,
    invoker: "public",
  },
  (req, res) => handleSubmit(req, res, {
    transact,
    debugEcho: DEBUG_ECHO_IP,
  }),
);

export { rebuildCampusAggregate } from "./aggregate.js";