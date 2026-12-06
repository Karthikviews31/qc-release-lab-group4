'use strict';

const checkQC = (() => {
  const model = typeof module === 'undefined' ? QC : require('./model.js');
  const close = (actual, expected, tolerance = 1e-7) => Math.abs(actual - expected) < tolerance;

  function deterministicChecks() {
    const standard = {
      ...model.defaults, days: 3, arrival: 1, arrivalDist: 'fixed', cv: 0, dueCV: 0,
      analysts: 1, instruments: 1, shifts: 3, shiftHours: 8, incubation: 4,
      analystTime: 2, testTime: 3, fillTime: 5, deadline: 9, batchSize: 1
    };
    const base = model.simulate(standard);
    const noInc = model.simulate({...standard, incubation: 0});
    const scheduled = model.simulate({
      ...standard, days: 1, arrival: 3, shifts: 1, incubation: 0, testTime: 7
    }).jobs[0];
    const batch = model.simulate({
      ...standard, arrival: 4, days: 1, batchSize: 2, batchWait: 24, setup: 2, incubation: 0
    });
    const timed = model.simulate({
      ...standard, days: 1, batchSize: 4, batchWait: 3, incubation: 0
    });
    const fill = model.simulate({
      ...standard, arrival: 4, days: 1, analystTime: 1, testTime: 1, fillTime: 10, incubation: 0, deadline: 5
    });
    const pull = model.simulate({
      ...standard, arrival: 4, days: 1, analystTime: 1, testTime: 1, incubation: 8, conwip: 1
    });
    const schedule = {...standard, seed: 0, arrival: 6, days: 1, analystTime: 10, deadline: 72, dueCV: 1};
    const fcfs = model.simulate(schedule).jobs;
    const edd = model.simulate({...schedule, rule: 'EDD'}).jobs;
    const spt = model.simulate({...schedule, cv: 0.45, rule: 'SPT'}).jobs;
    const alt = model.simulate({...model.defaults, rule: 'EDD', instruments: 3});
    const ref = model.simulate(model.defaults);
    const sharedDraws = alt.jobs.every((job, i) =>
      ['arrival', 'due', 'aWork', 'iWork'].every(key => job[key] === ref.jobs[i]?.[key]));
    const erlP = ((1.5 ** 2) / (2 * (1 - 0.75))) / (1 + 1.5 + (1.5 ** 2) / (2 * (1 - 0.75)));
    const erlC = erlP / (2 * (1 - 0.75));
    const approximate = model.vutWait(2, 0.75, 1, 1, 1);
    const relativeError = Math.abs(approximate - erlC) / erlC;

    return [
      {name: 'No queuing with fixed incubation', expected: 'QC hold is 2 + 3 + 4 = 9 h. End-to-end cycle time is 14 h.', pass: close(base.hold, 9) && close(base.cycle, 14) && close(base.queue, 0)},
      {name: 'Zero incubation', expected: 'QC hold is 5 h. A fill-finish start exactly at the due date counts as on time.', pass: close(noInc.hold, 5) && base.onTime === 1},
      {name: 'Off-shift pause and restart', expected: 'Analysis starts at hour 24. Instrument work starts at hour 26 and ends at hour 49.', pass: close(scheduled.aStart, 24) && close(scheduled.iStart, 26) && close(scheduled.iEnd, 49) && close(scheduled.pause, 16)},
      {name: 'Instrument batching and setup', expected: 'The first two batches share a run from hour 14 to hour 19. Setup is counted once per run.', pass: close(batch.jobs[0].iStart, 14) && close(batch.jobs[1].iEnd, 19) && close(batch.runSize, 2) && close(batch.load[1], 10 / 24)},
      {name: 'Partial group starts after the time limit', expected: 'The first batch starts instrument testing at hour 29.', pass: close(timed.jobs[0].iStart, 29)},
      {name: 'Finite fill-finish capacity', expected: 'The second batch is released at hour 14 and starts fill-finish at hour 18, after its hour 17 due date.', pass: close(fill.jobs[1].release, 14) && close(fill.jobs[1].fillStart, 18) && fill.jobs[1].late && close(fill.throughput, 1)},
      {name: 'CONWIP card release and external waiting', expected: 'Peak QC WIP is at most one batch. The second batch waits 4 h for admission.', pass: pull.peakWip === 1 && close(pull.jobs[1].external, 4) && close(pull.jobs[1].admit, pull.jobs[0].release)},
      {name: 'FCFS and EDD dispatch', expected: 'When the analyst becomes available at hour 14, FCFS selects batch 2 and EDD selects batch 3, which has the earlier due date.', pass: close(fcfs[1].aStart, 14) && close(edd[2].aStart, 14) && edd[2].due < edd[1].due},
      {name: 'SPT dispatch', expected: 'When the first analysis ends, SPT selects batch 3, which has the shortest analysis time.', pass: close(spt[2].aStart, spt[0].aEnd) && spt[2].aWork < spt[1].aWork},
      {name: 'Shared random seed', expected: 'Changing resources and dispatching by EDD preserves the same sampled arrivals, due dates, and service times.', pass: sharedDraws && alt.n === ref.n},
      {name: 'Little’s Law and cost totals', expected: 'WIP = TH × CT over the full window. Adding each cost component reproduces total cost.', pass: close(ref.fullWip, ref.fullThroughput * ref.cycle / 24) && close(ref.cost, Object.values(ref.costs).reduce((a, b) => a + b, 0))},
      {name: 'VUT approximation against Erlang C', expected: 'M/M/2 at 75% utilization. Relative difference: ' + (100 * relativeError).toFixed(2) + '% (test threshold: 5%).', pass: relativeError < 0.05},
      {name: 'Overload and empty arrival windows', expected: 'At 100% offered load or above, omit steady-state wait. With no arrivals, display an input message.', pass: Boolean(model.analytic({...standard, analysts: 1, arrival: 30}).reason && model.simulate({...standard, arrival: 0.01}).error)}
    ];
  }
  return deterministicChecks;
})();

if (typeof module !== 'undefined') module.exports = checkQC;
