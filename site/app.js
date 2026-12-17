'use strict';

const byId = (id) => document.getElementById(id);
const months = [
  { name: 'Июнь', warm: 92, hot: 9, previous: '' },
  { name: 'Июль', warm: 127, hot: 14, previous: 'июню' },
  { name: 'Август', warm: 176, hot: 18, previous: 'июлю' },
];
const cohorts = ['Тёплые контакты', 'Горячие заявки'];
const stages = [
  { title: 'Входящий поток', values: [100, 100] },
  { title: 'Начали диалог', values: [64, 82] },
  { title: 'Заказ или взнос', values: [18, 61] },
  { title: 'Полная оплата за 14 дней', values: [7, 43] },
];
const decimal = (value) => value.toLocaleString('ru-RU', { maximumFractionDigits: 1 });
function toggleGroup(id, onChange, initial) {
  const buttons = [...byId(id).querySelectorAll('button')];
  const select = (index) => {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', i === index));
    onChange(index);
  };
  buttons.forEach((button, i) => button.addEventListener('click', () => select(i)));
  select(initial);
  return select;
}

// Keep both series on one zero-based scale. The horizontal positions also
// define three hit areas so the months can be selected anywhere on the chart.
let period = 2;
function drawChart() {
  const svg = byId('curves');
  const w = svg.clientWidth;
  const h = svg.clientHeight;
  if (!w || !h) return;
  const inset = w < 400 ? 32 : 45;
  const bottom = h - 32;
  const x = (i) => inset + ((w - inset * 2) * i) / 2;
  const y = (value) => bottom - ((bottom - 20) * value) / 200;
  const cuts = [0, (x(0) + x(1)) / 2, (x(1) + x(2)) / 2, w];
  let html = `<defs>
    <linearGradient id="shade" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="#4979ff" stop-opacity=".19"/>
      <stop offset="1" stop-color="#4979ff" stop-opacity=".015"/>
    </linearGradient>
  </defs>`;
  for (let tick = 0; tick <= 150; tick += 50) {
    html += `<path d="M0 ${y(tick)} H${w}" stroke="#dfe5f1" stroke-dasharray="3 5"/>`;
  }
  html += `<path d="M${x(period)} 10 V${bottom}" stroke="#a7b9ee" stroke-dasharray="3 4"/>`;
  for (const [key, color, ink] of [
    ['warm', '#315bf5', '#204ccf'],
    ['hot', '#f5812d', '#a64a0b'],
  ]) {
    const points = months.map((m, i) => [x(i), y(m[key])]);
    const path = 'M' + points.join(' L');
    if (key === 'warm') {
      html += `<path d="${path}V${bottom}H${inset}Z" fill="url(#shade)"/>`;
    }
    html += `<path d="${path}" stroke="${color}" stroke-width="2.75"/>`;
    points.forEach(([cx, cy], i) => {
      const active = i === period;
      if (active) html += `<circle cx="${cx}" cy="${cy}" r="10" fill="${color}" opacity=".14"/>`;
      html += `<circle cx="${cx}" cy="${cy}" r="${active ? 5 : 4}"
        fill="${active ? color : '#fff'}" stroke="${active ? '#fff' : color}" stroke-width="2.25"/>
        <text x="${cx}" y="${cy - 13}" text-anchor="middle" fill="${ink}" stroke="white"
          stroke-width="5" paint-order="stroke" font-size="14" font-weight="800">${months[i][key]}</text>`;
    });
  }
  svg.innerHTML = html;
  byId('months').innerHTML = months
    .map(
      ({ name }, i) =>
        `<span data-month="${i}" style="width:${cuts[i + 1] - cuts[i]}px" class="${i === period ? 'active' : ''}">
      <b style="left:${x(i) - cuts[i]}px">${name}</b></span>`,
    )
    .join('');
}

const selectPeriod = toggleGroup(
  'period',
  (index) => {
    period = index;
    const month = months[index];
    for (const key of ['warm', 'hot']) {
      byId(key).textContent = month[key];
      byId(key + 'Change').textContent =
        index === 0
          ? ''
          : '+' + Math.round(100 * (month[key] / months[index - 1][key] - 1)) + '% к ' + month.previous;
    }
    byId('ratio').textContent = '1 горячая заявка на ' + decimal(month.warm / month.hot) + ' контакта';
    drawChart();
  },
  2,
);
new ResizeObserver(drawChart).observe(byId('plot'));
byId('months').addEventListener('click', (event) => {
  const target = event.target.closest('[data-month]');
  if (target) selectPeriod(Number(target.dataset.month));
});

// Both cohorts stay visible. Selection focuses the bars and the largest stage loss.
toggleGroup(
  'cohort',
  (group) => {
    const chart = byId('stages');
    chart.innerHTML = stages
      .map(({ title, values }) => {
        const cells = values.map((value, i) => {
          const tag = group === i ? 'strong' : 'span';
          return `<div class="stage-cell ${i === 0 ? 'warm' : 'hot'} ${i === group ? 'selected' : ''}">
        <span class="sr-only">${cohorts[i]}</span>
        <div class="bar"><span style="width:${value}%"></span></div>
        <${tag} class="percent">${value}%</${tag}></div>`;
        });
        return `<div class="stage"><span class="stage-title">${title}</span>${cells.join('')}</div>`;
      })
      .join('');
    const losses = stages
      .slice(1)
      .map((stage, index) => stages[index].values[group] - stage.values[group]);
    const worst = losses.indexOf(Math.max(...losses));
    byId('drop').textContent = '−' + losses[worst] + ' п. п.';
    byId('cohort-summary').textContent = ['до диалога', 'от диалога до заказа', 'от заказа до оплаты'][
      worst
    ];
  },
  0,
);

const slider = byId('people');
const dailyHours = 48;
const shiftHours = 7;
const minimum = Math.ceil(dailyHours / shiftHours);
function updateLoad() {
  const n = slider.valueAsNumber;
  const capacity = n * shiftHours;
  const diff = capacity - dailyHours;
  const status = byId('status');
  byId('count').textContent = n;
  byId('work').textContent = decimal(dailyHours / n) + ' ч';
  byId('capacity').textContent = Math.round((100 * dailyHours) / capacity) + '%';
  byId('hours').textContent = capacity + ' ч';
  byId('balance').textContent = (diff >= 0 ? 'Свободно ' : 'Не хватает ') + Math.abs(diff) + ' ч в день';
  const headcount = Math.ceil((n * 7) / 5);
  byId('scenario').innerHTML = `<span>Штат 5/2 без резерва</span><b>${headcount} человек</b>`;
  const [code, text] =
    n < minimum ? ['deficit', 'Дефицит'] : n === minimum ? ['balance', 'Баланс'] : ['reserve', 'Резерв'];
  status.dataset.state = code;
  status.textContent = text;
  slider.style.setProperty('--fill', ((n - slider.min) / (slider.max - slider.min)) * 100 + '%');
  byId('minus').disabled = n === Number(slider.min);
  byId('plus').disabled = n === Number(slider.max);
}
slider.addEventListener('input', updateLoad);
byId('plus').addEventListener('click', () => {
  slider.stepUp();
  updateLoad();
});
byId('minus').addEventListener('click', () => {
  slider.stepDown();
  updateLoad();
});
updateLoad();

const dialog = byId('decision');
byId('recommend').addEventListener('click', () => {
  dialog.showModal();
  dialog.querySelector('.decision-body').scrollTop = 0;
});
dialog.querySelector('.close').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', (e) => {
  if (e.target !== dialog) return;
  const box = dialog.getBoundingClientRect();
  if (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)
    dialog.close();
});
byId('toStaff').addEventListener('click', () => {
  dialog.close();
  location.hash = 'staff';
  slider.focus({ preventScroll: true });
});

const links = [...document.querySelectorAll('nav a')];
function highlightSection() {
  const atEnd = window.innerHeight + scrollY >= document.documentElement.scrollHeight - 2;
  const current = atEnd
    ? links.at(-1)
    : links
        .filter((link) => document.querySelector(link.hash).getBoundingClientRect().top <= 145)
        .at(-1) || links[0];
  links.forEach((link) => {
    if (link === current) link.setAttribute('aria-current', 'location');
    else link.removeAttribute('aria-current');
  });
}
window.addEventListener('scroll', highlightSection, { passive: true });
window.addEventListener('resize', highlightSection);
highlightSection();
