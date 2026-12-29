/* Aureum UI Foundation
 * A dependency-free compatibility layer for the current buildless preview.
 * Its contracts mirror the planned shadcn/ui, Radix, TanStack, RHF/Zod,
 * Query, Zustand, Recharts, FullCalendar, Lucide, Sonner, and Motion roles.
 */
(function createAureumUI(global) {
  const svg = (path, label = '') => `<svg class="aureum-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="${label ? 'false' : 'true'}"${label ? ` role="img" aria-label="${label}"` : ''}>${path}</svg>`;
  const paths = {
    search: '<circle cx="11" cy="11" r="7"></circle><path d="m20 20-4-4"></path>',
    bell: '<path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9"></path><path d="M10 21h4"></path>',
    calendar: '<rect x="3" y="4" width="18" height="17" rx="2"></rect><path d="M16 2v4M8 2v4M3 10h18"></path>',
    phone: '<path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1 1 .4 2 .7 2.8a2 2 0 0 1-.5 2.1L8 9.9a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.5c.9.3 1.8.6 2.8.7a2 2 0 0 1 1.8 2.1Z"></path>',
    close: '<path d="M6 6l12 12M18 6 6 18"></path>',
    menu: '<path d="M4 6h16M4 12h16M4 18h16"></path>',
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect>',
    records: '<rect x="4" y="3" width="16" height="18" rx="2"></rect><path d="M8 7h8M8 11h8M8 15h5"></path>',
    database: '<ellipse cx="12" cy="5" rx="8" ry="3"></ellipse><path d="M4 5v7c0 1.66 3.58 3 8 3s8-1.34 8-3V5M4 12v7c0 1.66 3.58 3 8 3s8-1.34 8-3v-7"></path>',
    inbox: '<path d="M4 4h16l2 10v6H2v-6L4 4Z"></path><path d="M2 14h6l2 3h4l2-3h6"></path>',
    team: '<circle cx="9" cy="7" r="3"></circle><circle cx="17" cy="9" r="2.5"></circle><path d="M2 20v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2H2ZM18 14a4 4 0 0 1 4 4v2h-3"></path>',
    logout: '<path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M10 12h11m-4-4 4 4-4 4"></path>',
    tasks: '<rect x="4" y="4" width="16" height="17" rx="2"></rect><path d="M9 3h6v4H9zM8 12l2 2 4-4M8 17h8"></path>',

    arrow: '<path d="M5 12h14M13 6l6 6-6 6"></path>',
    user: '<circle cx="12" cy="8" r="4"></circle><path d="M4 21a8 8 0 0 1 16 0"></path>'
    ,home: '<path d="m3 10 9-7 9 7"></path><path d="M5 9v11h14V9M9 20v-6h6v6"></path>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"></path><circle cx="9" cy="7" r="4"></circle><path d="M22 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"></path>',
    message: '<path d="M21 15a4 4 0 0 1-4 4H8l-5 3V7a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4Z"></path>',
    chart: '<path d="M4 19V5M4 19h16"></path><path d="m7 15 3-4 3 2 4-6"></path>',
    settings: '<path d="M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z"></path><path d="m19.4 15 .1.1a2 2 0 1 1-2.8 2.8l-.1-.1a2 2 0 0 0-3.4 1.4v.3a2 2 0 1 1-4 0v-.2A2 2 0 0 0 5.8 18l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1A2 2 0 0 0 1.6 12H1.3a2 2 0 1 1 0-4h.2a2 2 0 0 0 1.4-3.4l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1A2 2 0 0 0 9.1.4V.2a2 2 0 1 1 4 0v.2a2 2 0 0 0 3.4 1.4l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1A2 2 0 0 0 20.7 8h.2a2 2 0 1 1 0 4h-.2a2 2 0 0 0-1.3 3Z"></path>',
    plus: '<path d="M12 5v14M5 12h14"></path>',
    eye: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8S1 12 1 12Z"></path><circle cx="12" cy="12" r="3"></circle>',
    eyeOff: '<path d="M17.9 17.9A10.1 10.1 0 0 1 12 20C5 20 1 12 1 12a18.5 18.5 0 0 1 5.1-5.9M9.9 4.2A9.1 9.1 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.2 3.3"></path><path d="m1 1 22 22"></path><path d="M14.1 14.1a3 3 0 1 1-4.2-4.2"></path>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"></path>',
    key: '<path d="m21 2-2 2m-7.6 7.6a5.5 5.5 0 1 0-7.8 7.8 5.5 5.5 0 0 0 7.8-7.8Zm0 0L18 6l-2-2"></path>',
    mail: '<rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7"></path>'
  };

  const normalizeStatus = value => String(value || '').trim().toLowerCase();
  const badgeClass = value => {
    const status = normalizeStatus(value);
    if (['hot', 'booking', 'vip', 'high'].includes(status)) return 'badge-hot';
    if (['new', 'contacted', 'visit', 'active'].includes(status)) return 'badge-new';
    if (['warm', 'follow-up', 'medium', 'pending', 'rescheduled'].includes(status)) return 'badge-follow';
    if (['closed', 'completed', 'closed won'].includes(status)) return 'badge-completed';
    if (['overdue', 'missed', 'lost', 'closed lost'].includes(status)) return 'badge-overdue';
    return 'badge-neutral';
  };

  const escape = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character]));
  const debounce = (callback, wait = 250) => { let timer; return (...args) => { clearTimeout(timer); timer = setTimeout(() => callback(...args), wait); }; };
  const date = {
    isoToday: () => new Date().toISOString().slice(0, 10),
    isOverdue: (dateValue, timeValue, status) => status === 'Pending' && new Date(`${dateValue}T${timeValue || '23:59'}:00`).getTime() < Date.now(),
    format: (dateValue, timeValue) => { const value = new Date(`${dateValue}T${timeValue || '00:00'}:00`); return Number.isNaN(value.getTime()) ? `${dateValue || ''} ${timeValue || ''}`.trim() : (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(value) : value.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })); }
  };

  const validation = {
    required: (value, label = 'This field') => String(value || '').trim() ? '' : `${label} is required.`,
    email: value => !value || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? '' : 'Enter a valid email address.',
    phone: value => !value || /^[+\d][\d\s().-]{6,}$/.test(value) ? '' : 'Enter a valid phone number.',
    futureDate: value => !value || value >= date.isoToday() ? '' : 'Choose today or a future date.'
  };

  const table = (rows, { page = 1, pageSize = 10, sortKey = '', direction = 'asc', filter = '' } = {}) => {
    let output = Array.isArray(rows) ? [...rows] : [];
    if (filter) output = output.filter(row => Object.values(row).some(value => String(value || '').toLowerCase().includes(filter.toLowerCase())));
    if (sortKey) output.sort((a, b) => String(a[sortKey] ?? '').localeCompare(String(b[sortKey] ?? '')) * (direction === 'desc' ? -1 : 1));
    const total = output.length; const start = Math.max(0, (page - 1) * pageSize);
    return { rows: output.slice(start, start + pageSize), total, page, pageSize, pageCount: Math.max(1, Math.ceil(total / pageSize)) };
  };

  const render = {
    statusBadge: value => `<span class="badge ${badgeClass(value)}">${escape(value)}</span>`,
    statCard: (label, value, foot = '', tone = 'up') => `<div class="card kpi-card"><div class="kpi-label">${escape(label)}</div><div class="kpi-value">${escape(value)}</div><div class="kpi-foot"><span class="trend-${tone}">${escape(foot)}</span></div></div>`,
    empty: (title, copy = '', action = '') => `<div class="empty-state" role="status"><strong>${escape(title)}</strong>${escape(copy)}${action}</div>`,
    loading: (label = 'Loading') => `<div class="empty-state aureum-loading" role="status" aria-live="polite"><span class="skeleton-line"></span><strong>${escape(label)}</strong></div>`,
    error: (title, copy, action = '') => `<div class="empty-state aureum-error" role="alert"><strong>${escape(title)}</strong>${escape(copy)}${action}</div>`
  };

  global.AureumUI = { svg, icon: (name, label = '') => svg(paths[name] || paths.arrow, label), badgeClass, escape, debounce, date, validation, table, render };

  function enhanceTagDropdowns() {
    document.querySelectorAll('select.tag-multi-select[multiple]:not([data-tag-dropdown-ready])').forEach(select => {
      select.dataset.tagDropdownReady = 'true';
      const dropdown = document.createElement('details');
      dropdown.className = 'tag-dropdown';
      const labelElement = select.labels?.[0] || select.closest('.form-field')?.querySelector('label');
      const label = [...(labelElement?.childNodes || [])].filter(node => node.nodeType === 3).map(node => node.textContent).join(' ').trim() || 'Status tags';
      dropdown.innerHTML = `<summary aria-label="${escape(label)}"><span data-tag-summary></span><span aria-hidden="true">⌄</span></summary><div class="tag-dropdown-options" role="group" aria-label="${escape(label)} options">${[...select.options].map((option, index) => { const inputId = `${select.id || select.name || 'tag-select'}-option-${index}`; const inputName = `${select.name || 'tag'}-option`; return `<label class="tag-dropdown-option" for="${escape(inputId)}"><input id="${escape(inputId)}" name="${escape(inputName)}" type="checkbox" value="${escape(option.value)}" aria-label="${escape(option.textContent)}" ${option.selected ? 'checked' : ''} /><span>${escape(option.textContent)}</span></label>`; }).join('')}</div>`;
      select.hidden = true;
      select.after(dropdown);
      const summary = dropdown.querySelector('[data-tag-summary]');
      const sync = () => {
        const selected = [...select.selectedOptions].map(option => option.textContent);
        summary.textContent = selected.length ? selected.join(', ') : 'Select tags';
        dropdown.querySelectorAll('input').forEach(input => { input.checked = [...select.selectedOptions].some(option => option.value === input.value); input.disabled = select.disabled; });
      };
      dropdown.addEventListener('change', event => {
        const input = event.target;
        if (!input.matches('input[type="checkbox"]')) return;
        const option = [...select.options].find(item => item.value === input.value);
        if (option) option.selected = input.checked;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      });
      select.addEventListener('change', sync);
      select.form?.addEventListener('reset', () => queueMicrotask(() => { sync(); dropdown.open = false; }));
      sync();
    });
  }
  new MutationObserver(enhanceTagDropdowns).observe(document.body, { childList: true, subtree: true });
  enhanceTagDropdowns();
  document.addEventListener('click', event => {
    document.querySelectorAll('.tag-dropdown[open]').forEach(dropdown => {
      if (!dropdown.contains(event.target)) dropdown.open = false;
    });
    const label = event.target.closest('label[for]');
    const select = label && document.getElementById(label.htmlFor);
    if (select?.matches('select[data-tag-dropdown-ready]')) {
      event.preventDefault();
      const dropdown = select.nextElementSibling;
      dropdown.open = true; dropdown.querySelector('summary').focus();
    }
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      const dropdown = event.target.closest('.tag-dropdown[open]');
      if (dropdown) { dropdown.open = false; dropdown.querySelector('summary').focus(); event.preventDefault(); return; }
    }
    if (event.key !== 'Escape' || typeof state === 'undefined' || !state.drawer) return;
    state.drawer = null; state.followupMode = ''; render();
  });
}(window));
