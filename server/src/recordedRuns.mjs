// Poppy has one fixed PERMIT Mock lesson. A refused/errored Real run remains downloadable but cannot change it.
// Keep this lab-owned policy outside the pinned shared replay files, and share it with /api/sample, /api/info and doctor.
import { loadRecordings } from './recordings/replay.mjs';

export function loadPoppyRecordings({ recordings, mock, useCase }) {
  const expectedOutcome = () => mock().find((run) => run.useCase === useCase)?.outcome;
  const find = (...args) => {
    const recorded = recordings.find(...args);
    return recorded?.outcome === expectedOutcome() ? recorded : null;
  };
  return {
    find,
    doctorChecks() {
      const selected = recordings.find(useCase, {});
      const recordedAt = selected?.hops[0]?.recordedAt;
      const accepted = selected?.outcome === expectedOutcome();
      if (selected && !accepted) {
        return recordings.doctorChecks().map((check) => check.detail.includes(recordedAt)
          ? { ...check, detail: `${useCase} has a different outcome than this lab's fixed Mock lesson; Mock uses made-up data for it` }
          : check);
      }
      return recordings.doctorChecks();
    },
  };
}

export function loadRecordedRuns({ dir, labVersion, env, mock, useCase }) {
  return loadPoppyRecordings({ recordings: loadRecordings({ dir, labVersion, env }), mock, useCase });
}
