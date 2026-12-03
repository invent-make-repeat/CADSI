/**
 * A document is being opened (a tab switch, Open…, a reload): the previous one is already gone from the store
 * (actions.clearWorkspace marks the document closed) and the next one arrives after the server answers, a few
 * frames to a few hundred milliseconds later. The side panels use this to stay blank through that gap instead of
 * flashing their "No design open" messages and settling back a moment later. An open that fails ends the busy
 * state, so the real empty message returns then.
 */
export const openingDocument = (state: { doc: { open: boolean }; busy: boolean; phase: string }) =>
  !state.doc.open && state.busy && state.phase === 'opening';
