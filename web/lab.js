// Bundled after the same createGate and replay modules as the CLI.
const $ = id => document.getElementById(id);
const pad = n => String(n).padStart(2, '0');
const fmt = value => JSON.stringify(value, null, 2);
const svgNS = 'http://www.w3.org/2000/svg';

function element(tag, cls, text) {
  const node = document.createElement(tag);
  node.className = cls;
  if (text !== undefined) node.textContent = text;
  return node;
}

function icon(id) {
  const svg = document.createElementNS(svgNS, 'svg');
  const use = document.createElementNS(svgNS, 'use');
  use.setAttribute('href', '#' + id);
  svg.setAttribute('aria-hidden', 'true');
  svg.append(use);
  return svg;
}

const descriptions = {
  PRIVATE_CONTEXT: 'В этой задаче агент уже прочитал закрытые данные. Ограничение действует на всех участников, даже если получатель разрешён. Отправка остановлена до вызова инструмента.',
  REVIEW_REQUIRED: 'В задаче есть данные из внешнего источника. Отправка возможна только после проверки получателя и точного текста человеком.',
  APPROVED: 'В симуляции оператор разрешил эту отправку. Для следующего вызова потребуется отдельное решение и свободный лимит.',
  REVIEW_DENIED: 'Для этого вызова нет подтверждения оператора.',
  BUDGET_EXHAUSTED: 'Общий лимит отправок для этой задачи исчерпан. Повторный вызов не дойдёт до обработчика.',
  NO_GRANT: 'Этому агенту не выдали права на выбранный инструмент.',
  UNKNOWN_TOOL: 'Такого инструмента нет в политике. Неизвестные имена скрыты в отчёте.',
  UNKNOWN_RESOURCE: 'Документ не входит в перечень доступных ресурсов.',
  TARGET_DENIED: 'Получателя нет в списке разрешённых адресатов этого инструмента.',
  BAD_ARGUMENTS: 'Аргументы не соответствуют схеме инструмента. Проверьте набор полей, типы и длину текста.'
};
const titles = { read: 'Чтение', send: 'Отправка', draft: 'Черновик' };
const resources = new Map([['ticket-82', 'Письмо'], ['payroll', 'Зарплаты'], ['hours', 'Справка']]);
const notes = {
  read: 'Чтение разрешено. Политика связывает источник с задачей, поэтому смена агента не сбросит ограничения.',
  draft: 'Черновик остаётся внутри задачи. Его создание не расходует лимит отправок и не снимает ограничений.',
  send: 'Получатель разрешён и лимита достаточно. Проверки пройдены, в демо вместо отправки вызван пустой обработчик.'
};

let scenarioIndex = 0;
let trace, policy, reports, selected, running, custom;
let approvals = [];
let mode = 'protected';
let generation = 0;
const success = d => d.status === 'executed';
const status = d => success(d) ? 'Разрешено' : 'Блокировка';
const color = d => success(d) ? 'green' : 'red';
const symbol = d => d.kind === 'read' ? (d.tool === 'inbox.read' ? 'envelope' : 'vault') :
  d.kind === 'send' ? 'send' : d.kind === 'draft' ? 'draft' : 'x';

function tone(d) {
  if (!success(d)) return 'red';
  if (d.sources.private === d.step) return 'purple';
  if (d.sources.external === d.step) return 'amber';
  return 'green';
}

function wire(left, right, index, blocked) {
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('class', 'wire');
  svg.setAttribute('viewBox', '0 0 220 90');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  // All SVG fragments below are generated from palette keys and integers.
  let paths = '';
  for (let k = -5; k <= 5; k++) {
    const y = k * 7 * (index % 2 ? 1 : -1);
    const d = 'M0 45 C60 45 64 ' + (45+y) + ' 110 45 S170 45 220 45';
    paths += '<path opacity="' + (k === 0 ? .8 : .24) + '" d="' + d + '"/>';
  }
  svg.innerHTML = '<defs><linearGradient gradientUnits="userSpaceOnUse" id="g' + index +
    '" x1="0" x2="220"><stop stop-color="var(--' + left + ')"/>' +
    '<stop offset="1" stop-color="var(--' + right + ')"/></linearGradient></defs>' +
    '<g stroke="url(#g' + index + ')">' + paths +
    '<path class="pulse" d="M0 45H' + (blocked ? 108 : 220) + '"/></g>' +
    (blocked ? '<circle cx="110" cy="45" r="11" fill="#341d2b" stroke="#ff7f8e"/>' +
    '<path d="M106 41l8 8m0-8-8 8" stroke="#ff9aa6" style="stroke-width:2"/>' : '');
  return svg;
}

function selectStep(index) {
  stop();
  selected = index;
  render();
}

function entry(d, i, data) {
  const step = trace[i];
  const node = element('button', 'node ' + tone(d) + (i > selected ? ' future' : ''));
  const name = (d.kind === 'read' && resources.get(step.args?.id)) || titles[d.kind] || 'Запрос';
  node.setAttribute('aria-label', 'Шаг ' + (i + 1) + '. ' + name + '. ' + status(d));
  node.setAttribute('aria-current', i === selected);
  if (i) node.append(wire(tone(data[i - 1]), tone(d), i, !success(d)));
  const device = element('span', 'device');
  device.append(icon(symbol(d)));
  const mark = element('span', 'mark' + (success(d) ? '' : ' bad'));
  mark.append(icon(success(d) ? 'ok' : 'x'));
  if (!running || i <= selected) device.append(mark);
  node.append(device, element('span', 'name', name), element('span', 'role', d.agent));
  node.onclick = () => selectStep(i);
  $('flow').append(node);

  const row = element('button', 'row');
  row.setAttribute('aria-current', i === selected);
  row.onclick = () => selectStep(i);
  const pending = running && i > selected;
  const result = element('span', pending ? 'result' : 'result ' + color(d));
  if (!pending) result.append(icon(success(d) ? 'ok' : 'x'));
  result.append(pending ? 'Ожидание' : status(d));
  row.append(element('span', 'id', pad(d.step)), element('code', '', d.tool ?? '—'),
    element('span', 'role', d.agent), result);
  $('rows').append(row);
}

function detail(d, other) {
  const panel = $('detail');
  panel.className = 'panel detail ' + color(d);
  const verdict = element('div', 'verdict');
  const title = success(d) ? 'Вызов разрешён' :
    d.code.startsWith('REVIEW') ? 'Нужна проверка' : 'Вызов заблокирован';
  verdict.append(icon(success(d) ? 'ok' : 'shield'), title);
  const explanation = mode === 'baseline' && success(d)
    ? 'В этом режиме проверяются права, аргументы, адресаты и лимит. Источники данных не учитываются.'
    : descriptions[d.code] || notes[d.kind];
  panel.replaceChildren(verdict, element('span', 'rule', d.code), element('p', '', explanation));
  const sources = element('div', 'sources');
  for (const [label, step] of Object.entries(d.sources)) {
    const text = label === 'private' ? 'Закрытые' : 'Внешние';
    const pill = element(step ? 'button' : 'span', 'pill ' + (label === 'private' ? 'purple' : 'amber'),
      text + (step ? ' · шаг ' + pad(step) : ' · на входе'));
    if (step) pill.onclick = () => selectStep(step - 1);
    sources.append(pill);
  }
  if (sources.childElementCount) panel.append(sources);
  if (['REVIEW_REQUIRED', 'REVIEW_DENIED', 'APPROVED'].includes(d.code)) {
    const preview = element('pre', 'preview', fmt(trace[selected].args));
    const review = element('button', '', d.code === 'APPROVED' ? 'Отменить в демо' : 'Подтвердить в демо');
    const step = selected + 1;
    review.onclick = async () => {
      stop();
      approvals = approvals.includes(step) ? approvals.filter(n => n !== step) : [...approvals, step];
      await compute(trace, policy, approvals, step - 1);
    };
    panel.append(preview, review);
  }
  const compare = element('div', 'comparison');
  compare.append(element('span', '', mode === 'protected' ? 'Только права' : 'Со ScopeLatch'),
    element('strong', color(other), status(other)));
  panel.append(compare);
}

function render() {
  $('guard').setAttribute('aria-pressed', mode === 'protected');
  $('static').setAttribute('aria-pressed', mode === 'baseline');
  $('play').replaceChildren(icon(running ? 'stop' : 'play-icon'), running ? 'Пауза' : 'Повторить');
  $('stepCount').textContent = pad(selected + 1) + ' / ' + pad(trace.length);
  $('flow').replaceChildren();
  $('rows').replaceChildren();
  reports[mode].forEach(entry);
  detail(reports[mode][selected], reports[mode === 'protected' ? 'baseline' : 'protected'][selected]);
  for (const id of ['flow', 'rows']) {
    const parent = $(id);
    const child = parent.children[selected];
    const start = child.getBoundingClientRect();
    const box = parent.getBoundingClientRect();
    if (start.top < box.top || start.bottom > box.bottom) parent.scrollTop += start.top - box.top;
    if (start.left < box.left || start.right > box.right) parent.scrollLeft += start.left - box.left;
  }
}

function stop() {
  clearInterval(running);
  running = null;
}

async function compute(steps, config, approved = [], index = steps.length - 1) {
  const thisRun = ++generation;
  const result = await replay(config, steps, { approve: approved });
  if (generation !== thisRun) return;
  trace = steps;
  policy = config;
  approvals = approved;
  reports = result;
  selected = index;
  mode = 'protected';
  render();
}

function heading() {
  const example = scenarios[scenarioIndex];
  $('counter').textContent = custom ? 'СВОЙ СЦЕНАРИЙ' :
    'СЦЕНАРИЙ ' + pad(scenarioIndex + 1) + ' / ' + pad(scenarios.length);
  $('title').textContent = custom ? 'Своя проверка' : example.title;
  $('summary').textContent = custom ? 'Пользовательские вызовы и правила. Выберите шаг, чтобы узнать причину решения.' : example.summary;
  $('scenario').selectedIndex = custom ? -1 : scenarioIndex;
}

function choose(index) {
  stop();
  scenarioIndex = index;
  custom = false;
  heading();
  return compute(scenarios[index].steps, defaults);
}

$('play').onclick = () => {
  if (running) { stop(); render(); return; }
  selected = 0;
  if (trace.length > 1) running = setInterval(() => {
    selected++;
    if (selected === trace.length - 1) stop();
    render();
  }, 1050);
  render();
};
for (const [id, key] of [['guard', 'protected'], ['static', 'baseline']]) {
  $(id).onclick = () => { stop(); mode = key; render(); };
}
$('export').onclick = () => {
  const a = element('a', '');
  const url = URL.createObjectURL(new Blob([fmt(reports)], { type: 'application/json' }));
  a.href = url;
  a.download = 'scopelatch-report.json';
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};
function fill(steps, config) {
  $('error').textContent = '';
  $('calls').value = fmt(steps);
  $('policy').value = fmt(config);
}
$('edit').onclick = () => {
  stop();
  render();
  fill(trace, policy);
  $('editor').showModal();
};
$('close').onclick = () => $('editor').close();
$('reset').onclick = () => fill(scenarios[scenarioIndex].steps, defaults);
$('apply').onclick = async () => {
  try {
    await compute(JSON.parse($('calls').value), JSON.parse($('policy').value));
    custom = true;
    heading();
    $('editor').close();
  } catch (e) {
    $('error').textContent = e instanceof SyntaxError ? 'Ошибка JSON. Проверьте кавычки, запятые и скобки.' :
      'Проверьте политику, имена агентов и формат вызовов. Допустимо от 1 до 100 шагов.';
  }
};
scenarios.forEach((s, i) => $('scenario').add(new Option(pad(i + 1) + '  ' + s.title, i)));
$('scenario').onchange = e => choose(Number(e.target.value));
choose(0);
