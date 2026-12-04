import assert from "node:assert/strict";
import test from "node:test";
import { createInstallGate } from "../../utils/install-reset.js";

test("an install discards a stored stats record", () => {
  const gate = createInstallGate();
  assert.equal(gate.decide("install"), "reset");
  assert.equal(gate.acceptSaved(), false);
  assert.equal(gate.decide(null), "skip");
  assert.equal(gate.decide("update"), "skip");
});

test("a late install still rejects a saved record that was already being read", () => {
  const gate = createInstallGate();
  assert.equal(gate.decide(null), "load");
  assert.equal(gate.acceptSaved(), true);
  assert.equal(gate.decide("install"), "reset");
  assert.equal(gate.acceptSaved(), false);
});

test("an update and a normal startup keep the stored stats", () => {
  const update = createInstallGate();
  assert.equal(update.decide("update"), "load");
  assert.equal(update.acceptSaved(), true);
  assert.equal(update.decide(null), "skip");

  const startup = createInstallGate();
  assert.equal(startup.decide(null), "load");
  assert.equal(startup.acceptSaved(), true);
  assert.equal(startup.decide("update"), "skip");
});
