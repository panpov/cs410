// A fresh install must win over a storage read that is already in flight.
// Firefox keeps storage.local for a temporary add-on with a fixed id, so the
// next load would otherwise restore counts Chrome already deleted.

export function createInstallGate() {
  let reset = false;
  let loaded = false;
  return {
    decide(reason) {
      if (reason === "install") {
        reset = true;
        return "reset";
      }
      if (reset || loaded) return "skip";
      loaded = true;
      return "load";
    },
    acceptSaved() {
      return !reset;
    },
  };
}
