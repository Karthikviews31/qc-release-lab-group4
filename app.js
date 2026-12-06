'use strict';

const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, key =>
  ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[key]));
const number = (value, decimals = 1) => Number.isFinite(value) ? value.toLocaleString('en-US', {
  minimumFractionDigits: decimals, maximumFractionDigits: decimals
}) : '—';
const percent = value => number(value * 100) + '%';
const dollars = value => '$' + number(value, 0);
const signed = (value, decimals = 1) =>
  (Math.abs(value) < 0.5 * 10 ** -decimals ? '' : value > 0 ? '+' : '−') + number(Math.abs(value), decimals);
const signedCost = value => (Math.abs(value) < 0.5 ? '' : value > 0 ? '+' : '−') + dollars(Math.abs(value));
const pairs = items => '<dl class="stat-list">' + items.map(([label, value]) =>
  '<div><dt>' + esc(label) + '</dt><dd>' + esc(value) + '</dd></div>').join('') + '</dl>';
const table = (headers, rows, selectable = false) => '<table><thead><tr>' +
  headers.map(label => '<th scope="col">' + esc(label) + '</th>').join('') + '</tr></thead><tbody>' +
  rows.map((row, index) => '<tr' + (index === 0 ? ' class="first-row"' : '') + '>' +
    row.map((value, column) => column === 0
      ? '<th scope="row">' + (selectable && index > 0
        ? '<button class="table-action" type="button" data-demo="' + index + '">' + esc(value) + '</button>'
        : esc(value)) + '</th>'
      : '<td>' + esc(value) + '</td>').join('') + '</tr>').join('') + '</tbody></table>';

const controls = [
  ['Demand and Batch Arrivals', [
    ['arrival', 'Arrival rate', 'batches / day'], ['arrivalDist', 'Interarrival distribution'],
    ['arrivalCV', 'Interarrival time CV', 'Lognormal only'], ['days', 'Arrival window', 'days'],
    ['deadline', 'Fill-finish start deadline', 'Mean hours after arrival'], ['dueCV', 'Due-date allowance CV', '0 = fixed allowance'],
    ['seed', 'Random seed']
  ]],
  ['QC Resources and Work Times', [
    ['analysts', 'Analysts', 'people'], ['instruments', 'QC instruments', 'instruments'],
    ['shifts', 'Shifts per day', 'shifts'], ['shiftHours', 'Hours per shift', 'h'],
    ['analystTime', 'Mean analyst work time', 'h / batch'], ['testTime', 'Mean instrument work time', 'h / batch'],
    ['cv', 'Test-time variability', 'CV'], ['incubation', 'Fixed incubation', 'calendar h']
  ]],
  ['Scheduling, Batching, and Fill-Finish', [
    ['rule', 'Dispatch rule'], ['batchSize', 'Instrument batch size', 'Max. batches / run'],
    ['batchWait', 'Batch formation time limit', 'calendar h'], ['setup', 'Setup time per run', 'h / run'],
    ['conwip', 'QC CONWIP cap', '0 = off'], ['fillLanes', 'Fill-finish lines', 'lines'],
    ['fillTime', 'Fill-finish processing time', 'h / batch']
  ]],
  ['Costs', [
    ['laborCost', 'Analyst rate', '$ / analyst / scheduled h'], ['instrumentCost', 'Instrument rate', '$ / instrument / scheduled h'],
    ['fillCost', 'Fill-finish rate', '$ / line / operating h'], ['fixedCost', 'Fixed cost for the window', '$'],
    ['holdingCost', 'QC inventory holding', '$ / batch / day'], ['lateCost', 'Late-batch penalty', '$ / batch']
  ]]
];
const optionLabels = {
  exponential: 'Exponential (Poisson arrivals)', fixed: 'Fixed interval', lognormal: 'Lognormal',
  FCFS: 'FCFS · First Come, First Served', EDD: 'EDD · Earliest Due Date', SPT: 'SPT · Shortest Processing Time'
};
const englishStages = {Analysts: 'the analyst station', 'QC instruments': 'QC instruments', 'Fill-finish': 'fill-finish'};
const labels = new Map(controls.flatMap(([, inputs]) => inputs.map(([key, label]) => [key, label])));
const storageKey = 'qc-release-v1';
function shapeState(raw) {
  return {
    p: {...QC.defaults, ...raw?.p},
    name: typeof raw?.name === 'string' ? raw.name.slice(0, 80) : 'Current state',
    saved: Array.isArray(raw?.saved) ? raw.saved.filter(item => item?.p && item?.r &&
      typeof item.name === 'string' && (item.version !== 2 ||
        (Array.isArray(item.r.utilization) && item.r.utilization.length === 3))) : [],
    checks: Array.isArray(raw?.checks) ? raw.checks.filter(Number.isInteger) : [],
    dataNotes: typeof raw?.dataNotes === 'string' ? raw.dataNotes : ''
  };
}
let state;
try {
  state = shapeState(JSON.parse(localStorage.getItem(storageKey)));
} catch {
  state = shapeState(null);
}
let result;
let inputs;
let baselineName = 'Current state';
let comparisons = [];
let selected = 1;
let dirty = false;
let toastTimer;

function notify(message) {
  $('toast').textContent = message;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 3500);
}

function persist() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    notify('Browser storage is unavailable. Export a JSON backup from Research Notes.');
  }
}

function formField([key, label, unit]) {
  const element = QC.choices[key] ? '<select id="p-' + key + '">' + QC.choices[key].map(option =>
    '<option value="' + option + '">' + optionLabels[option] + '</option>').join('') + '</select>'
    : '<input id="p-' + key + '" type="number" required min="' + QC.fields[key][0] +
      '" max="' + QC.fields[key][1] + '" step="' + (QC.fields[key][2] ? '1' : 'any') + '">';
  return '<label for="p-' + key + '"><span>' + label + '</span>' +
    (unit ? '<small>' + unit + '</small>' : '') + element + '</label>';
}

$('controls').innerHTML = controls.map(([title, fields], i) => '<details' + (i < 2 ? ' open' : '') +
  '><summary>' + title + '</summary><div class="input-grid">' + fields.map(formField).join('') + '</div></details>').join('');

function fillForm(p, name) {
  labels.forEach((label, key) => { $('p-' + key).value = p[key]; });
  $('scenarioName').value = name;
  updateControlChoices();
}

function updateControlChoices() {
  $('p-arrivalCV').disabled = $('p-arrivalDist').value !== 'lognormal';
  $('p-batchWait').disabled = Number($('p-batchSize').value) === 1;
}

function readForm() {
  const p = {};
  labels.forEach((label, key) => {
    const element = $('p-' + key);
    if (!element.checkValidity() || element.value === '') {
      element.closest('details').open = true;
      element.focus();
      throw new Error('Check the allowed range for “' + label + '”.');
    }
    p[key] = QC.choices[key] ? element.value : Number(element.value);
  });
  QC.validate(p);
  return p;
}

function runCurrent(announce = true) {
  try {
    const p = readForm();
    const next = QC.simulate(p);
    if (next.error) throw new Error(next.error);
    inputs = p;
    result = next;
    baselineName = $('scenarioName').value.trim() || 'Current state';
    state.p = p;
    state.name = baselineName;
    dirty = false;
    persist();
    renderResult();
    buildComparisons();
    $('form-status').textContent = result.n + ' batches simulated · seed ' + p.seed;
    if (announce) notify('The workbench and scenario comparison have been updated.');
    return true;
  } catch (error) {
    $('form-status').textContent = error.message + (result ? ' Showing the last successful run.' : '');
    $('form-status').classList.add('error-text');
    $('comparison-status').textContent = 'The current inputs could not be run. Showing the last successful comparison.';
    return false;
  }
}

$('form').noValidate = true;
$('form').addEventListener('submit', event => { event.preventDefault(); runCurrent(); });
$('form').addEventListener('input', () => {
  dirty = true;
  updateControlChoices();
  $('form-status').classList.remove('error-text');
  $('form-status').textContent = 'Inputs changed. Run the simulation to update the results.';
  $('comparison-status').textContent = 'Inputs changed. Select Compare Current Inputs to refresh the comparison.';
});
$('reset').onclick = () => { fillForm(QC.defaults, 'Current state'); runCurrent(); };
$('presets').onclick = () => {
  if (!runCurrent(false)) {
    window.location.hash = 'lab';
    return;
  }
  notify('Compared scenarios using the current inputs.');
};

const partNames = ['Station queues and batching', 'Active QC service', 'Off-shift pauses', 'Fixed incubation', 'External CONWIP wait'];
const partColors = ['#b97739', '#317c77', '#788aab', '#87b6a4', '#b6a0c9'];
const partValues = r => [r.queue, r.service, r.pause, r.incubation, r.external];
const detailHeaders = ['Batch', 'Arrival (h)', 'Due date (h)', 'QC admission (h)', 'Analysis start (h)', 'Analysis end (h)', 'Instrument start (h)',
  'Instrument end (h)', 'QC release (h)', 'Fill-finish start (h)', 'Fill-finish completion (h)', 'QC hold h', 'Fill queue h', 'End-to-end CT (h)', 'Late'];
const batchRow = job => [job.id, job.arrival, job.due, job.admit, job.aStart, job.aEnd, job.iStart, job.iEnd,
  job.release, job.fillStart, job.fillEnd, job.hold, job.fillQueue, job.cycle, job.late ? 'Late' : 'On time'];

function renderResult() {
  const r = result;
  $('form-status').classList.remove('error-text');
  const cards = [
    ['Total QC hold time', number(r.hold), 'h', 'Arrival to QC release'],
    ['On-Time Fill-Finish Starts', number(r.onTime * 100), '%', r.lateCount + ' / ' + r.n + ' batches started late'],
    ['Throughput', number(r.throughput, 2), 'batches / day', 'Completed in the arrival window'],
    ['Total Modeled Cost', dollars(r.cost), '', dollars(r.costPer) + ' / arriving batch']
  ];
  $('metrics').innerHTML = cards.map(([label, value, unit, caption]) => '<article class="metric"><div>' + label +
    '</div><strong>' + value + ' <span>' + unit + '</span></strong><small>' + esc(caption) + '</small></article>').join('');

  const values = partValues(r);
  $('hold-chart').innerHTML = '<div class="stack" aria-hidden="true">' +
    values.map((value, index) => '<span style="width:' + (100 * value / r.hold) + '%;background:' + partColors[index] + '"></span>').join('') +
    '</div><div class="legend">' + values.map((value, index) => '<div><span class="swatch" style="background:' +
      partColors[index] + '"></span><span>' + partNames[index] + '</span><strong>' + number(value) + ' h</strong></div>').join('') + '</div>';

  $('resources').innerHTML = '<div class="resource-list">' + QC.stages.map((name, i) =>
    '<div class="resource-row"><strong>' + name + '</strong><div class="resource-meter" aria-hidden="true"><span style="width:' +
      (r.utilization[i] * 100) + '%"></span></div><span>Busy ' + percent(r.utilization[i]) +
      '</span><span class="' + (r.load[i] >= 1 ? 'error-text' : '') + '">Load ' + percent(r.load[i]) + '</span></div>').join('') +
    '</div><p class="resource-caption"><strong>System bottleneck · ' + r.bottleneck +
    '</strong><span>QC bottleneck ' + r.qcBottleneck + '</span></p>' +
    (r.load.some(load => load >= 1) ? '<p class="inline-warning">At least one resource needs as much or more work time than the arrival window provides. The simulation follows all batches through completion.</p>' : '');

  $('flow-metrics').innerHTML = pairs([
    ['QC queue time', number(r.queue) + ' h'],
    ['Post-release fill-finish queue', number(r.fillQueue) + ' h'],
    ['End-to-end cycle time', number(r.cycle) + ' h'], ['QC release throughput', number(r.qcThroughput, 2) + ' batches / day'],
    ['Average system WIP', number(r.wip, 2) + ' batches'], ['Average / peak WIP within QC', number(r.qcWip, 2) + ' / ' + r.peakWip + ' batches'],
    ['Mean batches per instrument run', number(r.runSize, 2) + ' batches'], ['On-time QC releases', percent(r.releaseOnTime)],
    ['Late-batch proportion', percent(r.late)], ['Time to clear batches after cutoff', number(r.drain) + ' h']
  ]);
  $('costs').innerHTML = pairs([
    ['Scheduled analysts', dollars(r.costs.labor)], ['Scheduled instruments', dollars(r.costs.instrument)],
    ['Fill-finish operating cost', dollars(r.costs.fill)], ['Fixed cost', dollars(r.costs.fixed)],
    ['QC inventory holding', dollars(r.costs.holding)], ['Late-batch penalties', dollars(r.costs.late)], ['Total cost', dollars(r.cost)]
  ]);

  const v = r.analytic;
  $('physics').innerHTML = '<p><strong>Little’s Law (all batches through completion)</strong> · ' + number(r.fullWip, 3) + ' batches = ' +
    number(r.fullThroughput, 3) + ' batches / day × ' + number(r.cycle / 24, 3) + ' days.</p>' +
    (v.reason ? '<p class="muted">' + esc(v.reason) + '</p>' :
      '<p><strong>Multi-server VUT (steady-state estimate)</strong> · Analyst CTq ' + number(v.qA) + ' h, instrument CTq ' +
      number(v.qI) + ' h. Adding both stations’ CTq + Te and incubation gives an estimated QC hold of ' + number(v.hold) +
      ' h. Simulated QC hold with explicit shifts is ' + number(r.hold) + ' h.</p>');
  const rows = r.jobs.slice(0, 50).map(job => batchRow(job).map((value, i) =>
    i > 0 && typeof value === 'number' ? number(value) : value));
  $('batch-table').innerHTML = table(detailHeaders, rows);
}

function variants(base) {
  const options = [];
  if (base.analysts < QC.fields.analysts[1]) options.push(['Add 1 Analyst', {analysts: base.analysts + 1}, 'adding one analyst']);
  if (base.instruments < QC.fields.instruments[1]) {
    const label = result.qcBottleneck.includes('QC instruments') ? 'Add 1 QC Instrument (Bottleneck)' : 'Add 1 QC Instrument';
    options.push([label, {instruments: base.instruments + 1}, 'adding one QC instrument']);
  }
  if (base.shifts < 3 && (base.shifts + 1) * base.shiftHours <= 24) {
    options.push(['Add 1 Daily Shift', {shifts: base.shifts + 1}, 'adding one daily shift']);
  } else if (base.shifts * base.shiftHours < 24) {
    options.push(['Extend QC Hours', {shiftHours: Math.min(base.shiftHours + 1, 24 / base.shifts)}, 'extending the daily QC schedule']);
  }
  for (const rule of QC.choices.rule) {
    if (rule !== base.rule) options.push([rule + ' Dispatch', {rule}, 'switching to ' + rule + ' scheduling']);
  }
  if (base.batchSize === 1) options.push(['Allow 2 Batches per Run', {batchSize: 2}, 'allowing two lots per instrument run']);
  else options.push(['Run 1 Batch at a Time', {batchSize: 1}, 'running one lot at a time']);
  if (base.conwip) options.push(['Turn Off CONWIP', {conwip: 0}, 'removing the CONWIP cap']);
  else options.push(['Cap QC WIP at 6 Batches', {conwip: 6}, 'capping QC WIP at six lots']);
  return options;
}

function compact(r) {
  const {jobs, ...summary} = r;
  return summary;
}

function buildComparisons() {
  const previous = comparisons[selected]?.name;
  comparisons = [{name: baselineName, p: {...inputs}, r: compact(result), version: 2}];
  for (const [name, change, english] of variants(inputs)) {
    const p = {...inputs, ...change};
    comparisons.push({name, p, english, r: compact(QC.simulate(p)), version: 2});
  }
  selected = comparisons.findIndex((item, index) => index > 0 && item.name === previous);
  if (selected < 1) selected = Math.max(1, comparisons.findIndex((item, index) => index > 0 &&
    item.p.instruments > inputs.instruments));
  $('comparison-status').textContent = inputs.days + ' days · ' + result.n + ' batches · seed ' + inputs.seed + ' · all batches tracked through completion';
  $('validation').innerHTML = '';
  renderComparison();
}

const compareHeaders = ['Scenario', 'Bottleneck', 'Analyst utilization', 'Instrument utilization', 'Fill utilization',
  'QC queue (h)', 'QC hold (h)', 'End-to-end CT (h)', 'TH (batches / day)', 'System WIP', 'Late', 'On-time starts', 'Total cost (USD)'];
const legacyResourceNames = new Map([
  ['分析人員', 'Analysts'], ['QC 儀器', 'QC instruments'], ['儀器', 'QC instruments']
]);
function displayBottleneck(value = '') {
  return String(value).split(' / ').map(resource => legacyResourceNames.get(resource) ?? resource).join(' / ');
}

function comparisonRow(item) {
  const {r} = item;
  const bottleneck = displayBottleneck(r.bottleneck);
  if (item.version !== 2) {
    return [item.name + ' (v1 snapshot)', bottleneck, '—', '—', '—', number(r.queue), number(r.hold), '—', '—', '—', '—', '—', number(r.cost, 0)];
  }
  return [item.name, bottleneck, ...r.utilization.map(percent), number(r.queue), number(r.hold),
    number(r.cycle), number(r.throughput, 2), number(r.wip, 2), percent(r.late), percent(r.onTime), number(r.cost, 0)];
}

function breakEven(base, next) {
  const fewer = base.lateCount - next.lateCount;
  if (fewer <= 0) return '';
  const delta = next.cost - next.costs.late - (base.cost - base.costs.late);
  if (delta <= 0) return 'Excluding late penalties, modeled cost stays the same or decreases.';
  return 'Break-even late-batch penalty: ' + dollars(delta / fewer) + ' per late batch avoided, with other costs held at their modeled values.';
}

function renderComparison() {
  const [{r: base}] = comparisons;
  const bestCost = comparisons.reduce((best, item) => item.r.cost < best.r.cost ? item : best);
  const bestOnTime = comparisons.reduce((best, item) => item.r.onTime > best.r.onTime ||
    (item.r.onTime === best.r.onTime && item.r.cost < best.r.cost) ? item : best);
  $('decision').textContent = 'The cards show the lowest-cost and highest-on-time scenarios for this run. If on-time rates tie, the lower-cost scenario is shown.';
  $('compare-stats').innerHTML = [
    ['Lowest Total Cost', bestCost.name, dollars(bestCost.r.cost), signedCost(bestCost.r.cost - base.cost) + ' vs. baseline'],
    ['Highest On-Time Start Rate', bestOnTime.name, percent(bestOnTime.r.onTime), signed((bestOnTime.r.onTime - base.onTime) * 100) + ' percentage points']
  ].map(([label, name, value, difference]) =>
    '<div><small>' + label + '</small><strong>' + esc(name) + '</strong><p>' + value + ' <span>' + difference + '</span></p></div>').join('');
  const max = Math.max(...comparisons.map(item => item.r.hold));
  $('compare-chart').innerHTML = comparisons.map((item, index) => '<div class="comparison-line' +
    (index === 0 ? ' baseline' : '') + '"><span>' + esc(item.name) + '</span><div aria-hidden="true"><i style="width:' +
    (item.r.hold / max * 100) + '%"></i></div><strong>' + number(item.r.hold) + ' h</strong></div>').join('');
  $('comparison').innerHTML = table(compareHeaders, comparisons.map(comparisonRow), true);
  $('demo-choice').innerHTML = comparisons.slice(1).map((item, index) =>
    '<option value="' + (index + 1) + '">' + esc(item.name) + '</option>').join('');
  $('demo-choice').value = selected;
  renderSpeech();
}

function renderSpeech() {
  const base = comparisons[0];
  const next = comparisons[selected];
  if (!next) return;
  const a = base.r;
  const b = next.r;
  const p = base.p;
  $('demo-source').textContent = 'Baseline: ' + base.name + ' · ' + p.days + ' days · ' + a.n + ' batches · shared seed ' + p.seed + ' · illustrative assumptions';
  const price = breakEven(a, b);
  const lever = next.english ?? 'using the custom plan “' + next.name + '”';
  $('marketing').innerHTML = '<p lang="en">Our QC manager needs to keep purified batches moving to fill-finish while controlling lab costs. In this illustrative run, <strong>' +
    esc(lever) + '</strong> changes average QC hold from <strong>' + number(a.hold) + ' to ' +
    number(b.hold) + ' hours</strong> and the share of on-time fill-finish starts from <strong>' + percent(a.onTime) +
    ' to ' + percent(b.onTime) + '</strong>. Modeled total cost changes from ' + dollars(a.cost) + ' to ' +
    dollars(b.cost) + '.</p>' + pairs([
      ['Change in QC hold', signed(b.hold - a.hold) + ' h'], ['Change in on-time rate', signed((b.onTime - a.onTime) * 100) + ' percentage points'],
      ['Change in total cost', signedCost(b.cost - a.cost)], ['Late batches (baseline / scenario)', a.lateCount + ' / ' + b.lateCount]
    ]) + (price ? '<p class="inline-note">' + esc(price) + '</p>' : '') +
    '<p class="muted">The QC manager makes this decision. Use these figures to explain the trade-off between capacity investment, on-time starts, and inventory cost.</p>';

  const v = a.analytic;
  const vutText = v.reason ? esc(v.reason) : 'In the baseline, steady-state VUT estimates QC queue times of ' +
    number(v.qA) + ' h and ' + number(v.qI) + ' h. The analytical estimate for total QC hold is ' + number(v.hold) + ' h.';
  const englishStage = value => value.split(' / ').map(stage => englishStages[stage]).join(' and ');
  const change = a.bottleneck === b.bottleneck
    ? 'The highest modeled workload relative to capacity remains at ' + englishStage(a.bottleneck) + '.'
    : 'The highest modeled workload relative to capacity shifts from ' + englishStage(a.bottleneck) + ' to ' + englishStage(b.bottleneck) + '.';
  $('technical').innerHTML = '<p lang="en">We used a discrete-event model with a QC release gate, a fixed incubation delay and finite fill-finish capacity. We reused the same arrival, service and due-date draws. The due date applies to the start of fill-finish.</p>' +
    '<p lang="en">' + change + ' We split QC hold into queue time, service, off-shift pauses, incubation and any wait for a CONWIP card. We use the multi-server VUT approximation under stable FCFS conditions with one lot per run, and match throughput, cycle time and WIP over the same window for Little’s Law.</p>' +
    pairs([
      ['Analyst / instrument load (baseline)', percent(a.load[0]) + ' / ' + percent(a.load[1])],
      ['System bottleneck (baseline / scenario)', a.bottleneck + ' / ' + b.bottleneck],
      ['QC queue (baseline / scenario)', number(a.queue) + ' / ' + number(b.queue) + ' h'],
      ['Average QC WIP (baseline / scenario)', number(a.qcWip, 2) + ' / ' + number(b.qcWip, 2) + ' batches']
    ]) + '<p class="inline-note">' + vutText + ' The Little’s Law check follows the same batches through completion. With CONWIP, QC release returns the card and any wait for a card counts toward QC hold.</p>' +
    '<p class="muted">Validation uses hand-calculated cases, an Erlang C benchmark, and shared seeds. Plant calibration requires actual shift schedules, batch timestamps, and costs.</p>';

  $('validation').innerHTML = '';
}

$('demo-choice').onchange = event => { selected = Number(event.target.value); renderSpeech(); };
$('comparison').onclick = event => {
  const button = event.target.closest('[data-demo]');
  if (!button) return;
  selected = Number(button.dataset.demo);
  $('demo-choice').value = selected;
  renderSpeech();
  window.location.hash = 'demo';
};
$('print').onclick = () => window.print();

function download(filename, text, type) {
  const url = URL.createObjectURL(new Blob([text], {type}));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csv(filename, rows) {
  const encode = raw => {
    const value = typeof raw === 'string' && /^[\t\r\n =+@-]*[=+@\-]/.test(raw) ? "'" + raw : raw;
    return '"' + String(value ?? '').replace(/"/g, '""') + '"';
  };
  download(filename, '\ufeff' + rows.map(row => row.map(encode).join(',')).join('\r\n'), 'text/csv;charset=utf-8');
}
$('batchCSV').onclick = () => {
  if (!result) return;
  csv('qc-batches.csv', [detailHeaders, ...result.jobs.map(batchRow)]);
};
$('compareCSV').onclick = () => {
  if (!comparisons.length) return;
  const headings = [...compareHeaders.slice(0, 11), 'On-time starts', 'Total cost (USD)', 'Arriving batches', 'Late batches', 'Input settings (JSON)'];
  const rows = comparisons.map(({name, p, r}) => [name, r.bottleneck, ...r.utilization, r.queue, r.hold,
    r.cycle, r.throughput, r.wip, r.late, r.onTime, r.cost, r.n, r.lateCount, JSON.stringify(p)]);
  csv('qc-scenario-comparison.csv', [headings, ...rows]);
};

function svgText(x, y, value, size = 15, weight = 400) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" font-weight="' + weight + '">' + esc(value) + '</text>';
}
function exportSVG(name, height, body) {
  download(name, '<svg xmlns="http://www.w3.org/2000/svg" width="900" height="' + height +
    '" viewBox="0 0 900 ' + height + '"><rect width="900" height="' + height +
    '" fill="white"/><g font-family="system-ui, sans-serif" fill="#163832">' + body + '</g></svg>', 'image/svg+xml');
}
$('holdSVG').onclick = () => {
  if (!result) return;
  const values = partValues(result);
  let x = 24;
  const bar = values.map((value, index) => {
    const width = 852 * value / result.hold;
    const rect = '<rect x="' + x + '" y="56" width="' + width + '" height="25" fill="' + partColors[index] + '"/>';
    x += width;
    return rect;
  }).join('');
  const legend = values.map((value, index) =>
    '<rect x="24" y="' + (106 + index * 26) + '" width="11" height="11" fill="' + partColors[index] + '"/>' +
    svgText(43, 116 + index * 26, partNames[index] + '  ' + number(value) + ' h')).join('');
  exportSVG('qc-hold-breakdown.svg', 245,
    svgText(24, 34, 'Total QC hold time · ' + number(result.hold) + ' h', 21, 650) + bar + legend);
};
$('compareSVG').onclick = () => {
  if (!comparisons.length) return;
  const max = Math.max(...comparisons.map(item => item.r.hold));
  const bars = comparisons.map((item, index) => {
    const top = 57 + index * 41;
    const label = item.name.length > 36 ? item.name.slice(0, 35) + '…' : item.name;
    return svgText(24, top + 18, label) + '<rect x="345" y="' + top + '" width="' +
      (430 * item.r.hold / max) + '" height="23" rx="3" fill="' + (index ? '#87b6a4' : '#317c77') + '"/>' +
      svgText(795, top + 18, number(item.r.hold) + ' h');
  }).join('');
  exportSVG('qc-what-if-comparison.svg', 75 + comparisons.length * 41,
    svgText(24, 34, 'QC Hold Time by Scenario', 21, 650) + bars);
};

const dataChecklist = ['Batch arrivals and station timestamps', 'Shift schedules and joint analyst-instrument use', 'Retests, deviations, and incubation capacity', 'Committed start times, holding costs, and equipment costs'];
$('checklist').innerHTML = dataChecklist.map((label, index) =>
  '<label class="check"><input type="checkbox" id="check-' + index + '"> ' + label + '</label>').join('');
function renderNotes() {
  dataChecklist.forEach((label, index) => { $('check-' + index).checked = state.checks.includes(index); });
  $('dataNotes').value = state.dataNotes;
  $('notebook').innerHTML = state.saved.length ? state.saved.map((item, index) => {
    const label = item.version === 2 ? 'Simulation v2' : 'v1 snapshot · On-time means QC release by the due date';
    const notes = [['assumptions', 'Assumptions and data sources'], ['notes', 'Interpretation'], ['next', 'Next steps'], ['feedback', 'Instructor and peer feedback']];
    const results = {...item.r, bottleneck: displayBottleneck(item.r.bottleneck)};
    if (results.qcBottleneck) results.qcBottleneck = displayBottleneck(results.qcBottleneck);
    return '<article class="card saved-card"><div class="card-title"><div><h3>' + esc(item.name) +
      '</h3><p class="muted">' + label + ' · ' + esc(String(item.date ?? '').slice(0, 10)) + '</p></div></div>' +
      '<p>QC hold ' + number(item.r.hold) + ' h · On time ' + percent(item.r.onTime) + ' · ' +
      esc(results.bottleneck) + ' · ' + dollars(item.r.cost) + '</p><div class="actions">' +
      '<button class="primary" data-load="' + index + '">Load Inputs</button><button class="secondary" data-alternative="' +
      index + '">Add to Current Comparison</button><button class="secondary" data-remove="' + index + '">Delete</button></div>' +
      '<details><summary>Full inputs and notes</summary><div class="input-grid">' + notes.map(([key, label]) =>
        '<label>' + label + '<textarea data-index="' + index + '" data-key="' + key + '" rows="3">' +
        esc(item[key]) + '</textarea></label>').join('') +
      '</div><pre>' + esc(JSON.stringify({inputs: item.p, results}, null, 2)) + '</pre></details></article>';
  }).join('') : '<article class="card"><p>Save a scenario in the Simulation Workbench to review its snapshot and record assumptions and feedback here.</p></article>';
  $('saved').innerHTML = state.saved.length ? table(compareHeaders, state.saved.map(comparisonRow))
    : '<p class="muted">No custom scenarios saved.</p>';
}
$('save').onclick = () => {
  if ((!result || dirty) && !runCurrent(false)) return;
  state.saved.push({
    version: 2, id: Date.now(), date: new Date().toISOString(), name: baselineName, p: {...inputs}, r: compact(result),
    assumptions: 'Illustrative scenario pending calibration with plant data.', notes: '', next: '', feedback: ''
  });
  persist();
  renderNotes();
  notify('Scenario inputs and results saved.');
};
$('notebook').addEventListener('input', event => {
  const {index, key} = event.target.dataset;
  if (!key) return;
  state.saved[Number(index)][key] = event.target.value;
  persist();
});
$('notebook').onclick = event => {
  const button = event.target.closest('button');
  if (!button) return;
  const {load, remove, alternative} = button.dataset;
  if (load !== undefined) {
    const item = state.saved[load];
    fillForm({...QC.defaults, ...item.p}, item.name);
    dirty = true;
    runCurrent();
    window.location.hash = 'lab';
  }
  if (remove !== undefined && confirm('Delete this scenario and its notes?')) {
    state.saved.splice(Number(remove), 1);
    persist();
    renderNotes();
  }
  if (alternative !== undefined) addAlternative(state.saved[alternative]);
};

function addAlternative(item) {
  if (!result || dirty) {
    notify('Run the simulation first to set the comparison baseline.');
    return;
  }
  const p = {...QC.defaults, ...item.p};
  const locked = ['arrival', 'arrivalDist', 'arrivalCV', 'days', 'seed', 'deadline', 'dueCV', 'analystTime',
    'testTime', 'cv', 'fillTime'];
  try {
    if (locked.some(key => p[key] !== inputs[key])) {
      throw new Error('The custom scenario must match the baseline arrival settings, window, seed, due dates, and processing times.');
    }
    const r = QC.simulate(p);
    comparisons.push({name: item.name + ' (custom)', p, r: compact(r), version: 2});
    selected = comparisons.length - 1;
    renderComparison();
    window.location.hash = 'compare';
    notify('Custom scenario added.');
  } catch (error) {
    notify(error.message);
  }
}

$('dataNotes').oninput = event => { state.dataNotes = event.target.value; persist(); };
dataChecklist.forEach((label, index) => {
  $('check-' + index).onchange = event => {
    state.checks = state.checks.filter(value => value !== index);
    if (event.target.checked) state.checks.push(index);
    persist();
  };
});
$('backup').onclick = () => download('qc-release-research.json', JSON.stringify({version: 2, ...state}, null, 2), 'application/json');
$('import').onclick = () => $('backup-file').click();
$('backup-file').onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  try {
    const raw = JSON.parse(await file.text());
    if (!raw?.p || !Array.isArray(raw.saved) || raw.saved.some(item => !item?.p || !item.r || typeof item.name !== 'string')) {
      throw new Error('Invalid backup format.');
    }
    const incoming = shapeState(raw);
    if (incoming.saved.length !== raw.saved.length) throw new Error('One or more scenario snapshots have an invalid format.');
    QC.validate(incoming.p);
    if (state.saved.length && !confirm('Replace your local research notes with this backup?')) return;
    state = incoming;
    fillForm(state.p, state.name);
    persist();
    renderNotes();
    runCurrent(false);
    notify('Research notes imported.');
  } catch (error) {
    notify('Import failed. ' + error.message);
  } finally {
    event.target.value = '';
  }
};

$('validate').onclick = () => {
  if (!comparisons.length) return;
  const button = $('validate');
  button.disabled = true;
  const base = comparisons[0];
  const alternative = comparisons[selected];
  const checks = checkQC();
  const rows = checks.map(check => [check.name, check.expected, check.pass ? 'PASS' : 'FAIL']);
  $('validation').innerHTML = table(['Check', 'Expected or observed result', 'Status'], rows) + '<p class="muted">Running 20 shared seeds…</p>';
  setTimeout(() => {
    try {
      const pairs = [];
      for (let i = 0; i < 20; i += 1) {
        const seed = (base.p.seed + Math.imul(i, 2654435761)) >>> 0;
        const a = QC.simulate({...base.p, seed});
        const b = QC.simulate({...alternative.p, seed});
        if (!a.error && !b.error) pairs.push([a, b]);
      }
      if (!pairs.length) throw new Error('No batches arrived in any of the replications.');
      const detail = measure => {
        const values = pairs.map(([a, b]) => measure(b) - measure(a));
        const avg = values.reduce((sum, value) => sum + value, 0) / values.length;
        return [avg, Math.min(...values), Math.max(...values)];
      };
      const differences = [
        ['QC hold h', ...detail(r => r.hold).map(value => signed(value))],
        ['On-time rate (percentage points)', ...detail(r => 100 * r.onTime).map(value => signed(value))],
        ['Total cost (USD)', ...detail(r => r.cost).map(signedCost)]
      ];
      $('validation').innerHTML = table(['Check', 'Expected or observed result', 'Status'], rows) +
        '<h4>Seed sensitivity · ' + esc(alternative.name) + ' vs. ' + esc(base.name) + '</h4>' +
        table(['Metric', 'Mean difference', 'Minimum', 'Maximum'], differences) +
        '<p class="muted">' + pairs.length + ' of 20 paired runs had batch arrivals. The range reports the smallest and largest differences across those seeds.</p>';
    } catch (error) {
      $('validation').innerHTML = table(['Check', 'Expected or observed result', 'Status'], rows) + '<p class="error-text">' + esc(error.message) + '</p>';
    } finally {
      button.disabled = false;
    }
  }, 30);
};

function activate() {
  const tabs = ['lab', 'compare', 'data', 'demo', 'notes'];
  const hash = window.location.hash.slice(1);
  const tab = tabs.includes(hash) ? hash : 'lab';
  for (const name of tabs) $(name).hidden = name !== tab;
  document.querySelectorAll('nav a').forEach(link => {
    if (link.hash === '#' + tab) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', activate);
fillForm(state.p, state.name);
renderNotes();
runCurrent(false);
activate();
