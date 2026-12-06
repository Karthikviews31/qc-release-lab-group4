'use strict';

const QC = (() => {
  const defaults = {
    arrival: 1.5, arrivalDist: 'exponential', arrivalCV: 1, analystTime: 4, testTime: 8,
    cv: 0.6, analysts: 2, instruments: 2, shifts: 1, shiftHours: 8, incubation: 24,
    batchSize: 1, batchWait: 8, setup: 0, rule: 'FCFS', conwip: 0, deadline: 72,
    dueCV: 0.2, days: 30, seed: 42, fillTime: 8, fillLanes: 1, laborCost: 45,
    instrumentCost: 20, fillCost: 0, fixedCost: 2000, holdingCost: 120, lateCost: 500
  };

  const fields = {
    arrival: [0.01, 30], arrivalCV: [0, 3], analystTime: [0.1, 100], testTime: [0.1, 200],
    cv: [0, 3], analysts: [1, 20, true], instruments: [1, 20, true], shifts: [1, 3, true],
    shiftHours: [1, 24], incubation: [0, 1440], batchSize: [1, 20, true],
    batchWait: [0, 168], setup: [0, 72], conwip: [0, 500, true], deadline: [1, 4320],
    dueCV: [0, 2], days: [1, 120, true], seed: [0, 4294967295, true],
    fillTime: [0.1, 240], fillLanes: [1, 20, true], laborCost: [0, 10000],
    instrumentCost: [0, 10000], fillCost: [0, 10000], fixedCost: [0, 100000000],
    holdingCost: [0, 1000000], lateCost: [0, 1000000]
  };
  const choices = {arrivalDist: ['exponential', 'fixed', 'lognormal'], rule: ['FCFS', 'EDD', 'SPT']};
  const stages = ['Analysts', 'QC instruments', 'Fill-finish'];
  const eps = 1e-8;

  function validate(p) {
    for (const [key, [min, max, integer]] of Object.entries(fields)) {
      if (!Number.isFinite(p[key]) || p[key] < min || p[key] > max || (integer && !Number.isInteger(p[key]))) {
        throw new Error('Invalid input: ' + key);
      }
    }
    for (const [key, options] of Object.entries(choices)) {
      if (!options.includes(p[key])) throw new Error('Invalid input: ' + key);
    }
    if (p.shifts * p.shiftHours > 24) throw new Error('Total scheduled hours cannot exceed 24 per day.');
  }

  function random(seed) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(1664525, state) + 1013904223) >>> 0;
      return (state + 0.5) / 4294967296;
    };
  }

  function makeJobs(p) {
    const arrivalRandom = random(p.seed ^ 0x27d4eb2f);
    const serviceRandom = random(p.seed ^ 0x9e3779b9);
    const dueRandom = random(p.seed ^ 0x85ebca6b);
    const lognormal = (mean, cv, rng) => {
      if (cv === 0) return mean;
      const variance = Math.log1p(cv ** 2);
      const normal = Math.sqrt(-2 * Math.log(rng())) * Math.cos(2 * Math.PI * rng());
      return mean * Math.exp(Math.sqrt(variance) * normal - variance / 2);
    };

    let arrival = 0;
    const jobs = [];
    while (jobs.length < 10000) {
      const meanInterval = 24 / p.arrival;
      let interval = meanInterval;
      if (p.arrivalDist === 'exponential') interval *= -Math.log(arrivalRandom());
      if (p.arrivalDist === 'lognormal') interval = lognormal(meanInterval, p.arrivalCV, arrivalRandom);
      arrival += interval;
      if (arrival > p.days * 24 + eps) return jobs;
      jobs.push({
        id: jobs.length + 1, arrival, due: arrival + lognormal(p.deadline, p.dueCV, dueRandom),
        aWork: lognormal(p.analystTime, p.cv, serviceRandom),
        iWork: lognormal(p.testTime, p.cv, serviceRandom), fWork: p.fillTime
      });
    }
    throw new Error('This run exceeds 10,000 batches. Shorten the arrival window.');
  }

  function workClock(hours) {
    const elapsed = time => Math.floor(time / 24) * hours + Math.min(time % 24, hours);
    const open = time => hours === 24 || time % 24 < hours - eps;
    const nextOpen = time => (Math.floor(time / 24) + 1) * 24;
    function finish(time, duration) {
      if (hours === 24) return time + duration;
      const position = (time % 24) + duration;
      let days = Math.floor(position / hours);
      let offset = position - days * hours;
      if (offset < eps && days > 0) {
        days -= 1;
        offset = hours;
      }
      return (Math.floor(time / 24) + days) * 24 + offset;
    }
    return {elapsed, open, nextOpen, finish};
  }

  function priority(queue, rule, ready, work) {
    const fcfs = (a, b) => a[ready] - b[ready] || a.id - b.id;
    if (rule === 'EDD') return queue.sort((a, b) => a.due - b.due || fcfs(a, b));
    if (rule === 'SPT') return queue.sort((a, b) => a[work] - b[work] || fcfs(a, b));
    return queue.sort(fcfs);
  }

  function runFlow(p, jobs, clock) {
    let now = 0;
    let arrivalIndex = 0;
    let waitingIndex = 0;
    let active = 0;
    let peakWip = 0;
    let completed = 0;
    let aBusy = 0;
    let iBusy = 0;
    let fBusy = 0;
    const aQueue = [];
    const iQueue = [];
    const fQueue = [];
    let events = [];
    const runs = [];

    function release(job, at) {
      job.release = at;
      fQueue.push(job);
      active -= 1;
    }

    function complete(event) {
      const {kind, time, job} = event;
      if (kind === 'analyst') {
        aBusy -= 1;
        job.aEnd = time;
        iQueue.push(job);
      } else if (kind === 'instrument') {
        iBusy -= 1;
        for (const member of event.group) {
          if (p.incubation === 0) release(member, time);
          else events.push({kind: 'release', time: time + p.incubation, job: member});
        }
      } else if (kind === 'release') {
        release(job, time);
      } else {
        fBusy -= 1;
        completed += 1;
      }
    }

    while (completed < jobs.length) {
      const future = [];
      for (const event of events) {
        if (event.time <= now + eps) complete(event);
        else future.push(event);
      }
      events = future;

      while (arrivalIndex < jobs.length && jobs[arrivalIndex].arrival <= now + eps) arrivalIndex += 1;
      while (waitingIndex < arrivalIndex && (!p.conwip || active < p.conwip)) {
        const job = jobs[waitingIndex++];
        job.admit = now;
        aQueue.push(job);
        active += 1;
      }
      peakWip = Math.max(peakWip, active);

      let batchingWake = Infinity;
      if (clock.open(now)) {
        if (aQueue.length && aBusy < p.analysts) priority(aQueue, p.rule, 'admit', 'aWork');
        while (aQueue.length && aBusy < p.analysts) {
          const job = aQueue.shift();
          job.aStart = now;
          events.push({kind: 'analyst', time: clock.finish(now, job.aWork), job});
          aBusy += 1;
        }
        if (iQueue.length && iBusy < p.instruments) priority(iQueue, p.rule, 'aEnd', 'iWork');
        while (iQueue.length && iBusy < p.instruments) {
          const oldest = iQueue.reduce((first, job) => job.aEnd < first.aEnd ? job : first);
          const due = oldest.aEnd + p.batchWait;
          if (iQueue.length < p.batchSize && now + eps < due) {
            batchingWake = due;
            break;
          }
          // Once a lot times out, it gets a place in the next run even under EDD or SPT.
          if (now + eps >= due && p.batchSize > 1) iQueue.splice(iQueue.indexOf(oldest), 1);
          const group = now + eps >= due && p.batchSize > 1
            ? [oldest, ...iQueue.splice(0, p.batchSize - 1)]
            : iQueue.splice(0, p.batchSize);
          const work = p.setup + Math.max(...group.map(job => job.iWork));
          const end = clock.finish(now, work);
          for (const job of group) {
            job.iStart = now;
            job.iEnd = end;
            job.iRunWork = work;
          }
          runs.push({start: now, end, work, size: group.length});
          events.push({kind: 'instrument', time: end, group});
          iBusy += 1;
        }
      }

      if (fQueue.length && fBusy < p.fillLanes) priority(fQueue, p.rule, 'release', 'fWork');
      while (fQueue.length && fBusy < p.fillLanes) {
        const job = fQueue.shift();
        job.fillStart = now;
        job.fillEnd = now + job.fWork;
        events.push({kind: 'fill', time: job.fillEnd, job});
        fBusy += 1;
      }

      if (completed === jobs.length) break;
      const needsOpen = !clock.open(now) &&
        ((aQueue.length && aBusy < p.analysts) || (iQueue.length && iBusy < p.instruments));
      let next = Math.min(
        jobs[arrivalIndex]?.arrival ?? Infinity, batchingWake, needsOpen ? clock.nextOpen(now) : Infinity
      );
      for (const event of events) next = Math.min(next, event.time);
      if (!Number.isFinite(next) || next <= now) throw new Error('The event clock could not advance. Adjust the inputs and try again.');
      now = next;
    }
    return {runs, peakWip};
  }

  const sum = values => values.reduce((total, value) => total + value, 0);
  const wipArea = (jobs, startKey, endKey, horizon) =>
    sum(jobs.map(job => Math.max(0, Math.min(job[endKey], horizon) - job[startKey])));

  function vutWait(c, u, ca2, ce2, te) {
    if (u >= 1) return null;
    return (ca2 + ce2) / 2 * u ** (Math.sqrt(2 * (c + 1)) - 1) / (c * (1 - u)) * te;
  }

  function analytic(p) {
    if (p.rule !== 'FCFS' || p.batchSize !== 1 || p.conwip) {
      return {reason: 'The VUT estimate applies to FCFS, one batch per instrument run, and no CONWIP cap.'};
    }
    const dayHours = p.shifts * p.shiftHours;
    const lam = p.arrival / 24;
    const ca2 = p.arrivalDist === 'exponential' ? 1 : p.arrivalDist === 'fixed' ? 0 : p.arrivalCV ** 2;
    const ceA2 = p.cv ** 2;
    const ceI2 = (p.cv * p.testTime / (p.testTime + p.setup)) ** 2;
    const teA = p.analystTime * 24 / dayHours;
    const teI = (p.testTime + p.setup) * 24 / dayHours;
    const uA = lam * teA / p.analysts;
    const uI = lam * teI / p.instruments;
    if (uA >= 1 || uI >= 1) return {uA, uI, reason: 'The nominal load on analysts or instruments is at least 100%, so there is no steady-state CTq estimate.'};
    const cdA2 = 1 + (1 - uA ** 2) * (ca2 - 1) + (uA ** 2 / Math.sqrt(p.analysts)) * (ceA2 - 1);
    const qA = vutWait(p.analysts, uA, ca2, ceA2, teA);
    const qI = vutWait(p.instruments, uI, cdA2, ceI2, teI);
    return {uA, uI, ca2, cdA2, ceA2, ceI2, teA, teI, qA, qI,
      hold: qA + teA + qI + teI + p.incubation};
  }

  function simulate(p) {
    validate(p);
    const horizon = p.days * 24;
    const jobs = makeJobs(p);
    if (!jobs.length) return {error: 'No batches arrived in this window with the selected seed. Extend the arrival window or increase the arrival rate.'};
    const clock = workClock(p.shifts * p.shiftHours);
    const {runs, peakWip} = runFlow(p, jobs, clock);
    const n = jobs.length;
    const avg = key => sum(jobs.map(job => job[key])) / n;
    const lastFill = Math.max(...jobs.map(job => job.fillEnd));
    const span = Math.max(horizon, lastFill);
    const fullTime = clock.elapsed(horizon);
    const lastTest = Math.max(horizon, ...runs.map(run => run.end));
    for (const job of jobs) {
      job.external = Math.max(0, job.admit - job.arrival);
      job.aQueue = Math.max(0, job.aStart - job.admit);
      job.iQueue = Math.max(0, job.iStart - job.aEnd);
      job.service = job.aWork + job.iRunWork;
      job.pause = Math.max(0, job.iEnd - job.iStart + job.aEnd - job.aStart - job.service);
      job.hold = job.release - job.arrival;
      job.fillQueue = job.fillStart - job.release;
      job.cycle = job.fillEnd - job.arrival;
      job.late = job.fillStart > job.due + eps;
    }

    const qcBusyInWindow = (start, end) => Math.max(0, clock.elapsed(Math.min(end, horizon)) - clock.elapsed(start));
    const aWork = sum(jobs.map(job => job.aWork));
    const iWork = sum(runs.map(run => run.work));
    const fWork = sum(jobs.map(job => job.fWork));
    const utilization = [
      sum(jobs.map(job => qcBusyInWindow(job.aStart, job.aEnd))) / (p.analysts * fullTime),
      sum(runs.map(run => qcBusyInWindow(run.start, run.end))) / (p.instruments * fullTime),
      sum(jobs.map(job => Math.max(0, Math.min(job.fillEnd, horizon) - job.fillStart))) / (p.fillLanes * horizon)
    ].map(value => Math.min(1, value));
    const load = [aWork / (p.analysts * fullTime), iWork / (p.instruments * fullTime), fWork / (p.fillLanes * horizon)];
    const limiting = values => stages.slice(0, values.length).filter((stage, index) =>
      Math.abs(values[index] - Math.max(...values)) < eps).join(' / ');
    const lateCount = jobs.filter(job => job.late).length;
    const releaseLate = jobs.filter(job => job.release > job.due + eps).length;
    const costs = {
      labor: p.analysts * clock.elapsed(lastTest) * p.laborCost,
      instrument: p.instruments * clock.elapsed(lastTest) * p.instrumentCost,
      fill: fWork * p.fillCost,
      fixed: p.fixedCost,
      holding: sum(jobs.map(job => job.hold)) / 24 * p.holdingCost,
      late: lateCount * p.lateCost
    };
    const cost = sum(Object.values(costs));
    const hold = avg('hold');
    const cycle = avg('cycle');

    return {
      jobs, n, span, utilization, load, bottleneck: limiting(load), qcBottleneck: limiting(load.slice(0, 2)),
      external: avg('external'), aQueue: avg('aQueue'), iQueue: avg('iQueue'), queue: avg('aQueue') + avg('iQueue'),
      service: avg('service'), pause: avg('pause'), incubation: p.incubation, hold, fillQueue: avg('fillQueue'), cycle,
      throughput: jobs.filter(job => job.fillEnd <= horizon + eps).length / p.days,
      qcThroughput: jobs.filter(job => job.release <= horizon + eps).length / p.days,
      fullThroughput: n * 24 / span,
      wip: wipArea(jobs, 'arrival', 'fillEnd', horizon) / horizon,
      qcWip: wipArea(jobs, 'admit', 'release', horizon) / horizon,
      fullWip: wipArea(jobs, 'arrival', 'fillEnd', span) / span,
      peakWip, lateCount, late: lateCount / n, onTime: 1 - lateCount / n, releaseOnTime: 1 - releaseLate / n,
      cost, costPer: cost / n, costs, runSize: n / runs.length, drain: span - horizon, analytic: analytic(p)
    };
  }

  return {defaults, fields, choices, stages, validate, simulate, analytic, vutWait, workClock};
})();

if (typeof module !== 'undefined') module.exports = QC;
