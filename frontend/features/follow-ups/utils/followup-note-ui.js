(function () {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  const followUpConstants = () => window.AureumFollowUpConstants || {};
  const messageFormat = () => window.AureumFollowUpMessageFormat || {};
  const taskDefinitions = () => followUpConstants().taskTypes || [];
  const taskDefinition = raw => {
    const normalized = String(raw || '').trim().toLowerCase();
    return taskDefinitions().find(item => item.label.toLowerCase() === normalized || (item.legacyValues || []).some(value => String(value).toLowerCase() === normalized))
      || taskDefinitions().find(item => item.label === 'Meeting')
      || { label: 'Meeting', legacyValue: 'Meeting', subtypes: ['Company'], outcomes: ['Done', 'Attempt'] };
  };
  const legacyType = (label, channel = '') => {
    if (label === 'Message' && channel) return channel === 'Catalogue' ? 'Catalogue sent' : channel;
    return taskDefinition(label).legacyValue || label || 'Meeting';
  };
  const scheduleParts = instant => {
    const parts = window.AureumFollowUpDateUtils.zonedNowParts(instant);
    return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
  };
  const roundedFutureParts = (minutes = 60) => {
    const instant = new Date(Date.now() + minutes * 60000);
    instant.setSeconds(0, 0);
    const remainder = instant.getMinutes() % 5;
    if (remainder) instant.setMinutes(instant.getMinutes() + (5 - remainder));
    return scheduleParts(instant);
  };
  const noteTemplateMarkup = () => {
    const templates = followUpConstants().noteTemplates || {};
    return `<div class="followup-note-templates history-note-templates" aria-label="Prefilled note templates">${Object.entries(templates).map(([channel, template]) => `<button type="button" class="table-action" data-followup-note-template="${escape(channel)}" data-template="${escape(template)}">${escape(channel)}</button>`).join('')}</div>`;
  };
  const callChoices = allowTerminal => [
    { id: 'answered', icon: '&#9742;', label: 'Answered', description: 'Customer picked up the call', taskType: 'Call', action: 'Call', subtype: 'Answered', outcomes: ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later', 'Payment-plan discussion', ...(allowTerminal ? ['Not Interested'] : [])] },
    { id: 'not-answered', icon: '&#9742;', label: 'Not answered', description: 'Customer did not pick up', taskType: 'Call', action: 'Call', subtype: 'Not answered', outcomes: ['Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected'] }
  ];
  const messageChoices = () => [
    { id: 'whatsapp', icon: '&#128172;', label: 'WhatsApp', description: 'Send or record a WhatsApp message', taskType: 'Message', action: 'Message', subtype: 'WhatsApp', channel: 'WhatsApp', outcomes: ['Sent', 'Delivered', 'Read', 'Customer replied', 'No reply', 'Failed'] },
    { id: 'sms', icon: '&#128172;', label: 'SMS', description: 'Send or record an SMS', taskType: 'Message', action: 'Message', subtype: 'SMS', channel: 'SMS', outcomes: ['Sent', 'Delivered', 'Customer replied', 'No reply', 'Delivery failed'] },
    { id: 'email', icon: '&#9993;', label: 'Email', description: 'Send or record an email', taskType: 'Message', action: 'Message', subtype: 'Email', channel: 'Email', outcomes: ['Sent', 'Opened', 'Customer replied', 'No reply', 'Bounced'] },
    { id: 'catalogue', icon: '&#128196;', label: 'Catalogue', description: 'Share project or unit details', taskType: 'Message', action: 'Message', subtype: 'Catalogue', channel: 'Catalogue', outcomes: ['Sent/shared', 'Customer requested details', 'Customer replied', 'Not delivered'] }
  ];
  const workflowGroups = (mode = 'recent', { simplifiedNext = false } = {}) => {
    const recent = mode !== 'next';
    const meetingGroup = {
      key: 'Meeting', label: 'Meeting', icon: '&#128101;', sectionLabel: recent ? 'Meeting task' : 'Choose next task',
      choices: recent ? [
        { id: 'company', icon: '&#127970;', label: 'Company', description: 'Meeting at the Aureum office or company', taskType: 'Meeting', action: 'Meeting', subtype: 'Company', outcomes: ['Done', 'Attempt'] },
        { id: 'outside', icon: '&#128205;', label: 'Outside', description: 'Meeting outside the company', taskType: 'Meeting', action: 'Meeting', subtype: 'Outside', outcomes: ['Done', 'Attempt'], evidenceRequired: true },
        { id: 'video-meeting', icon: '&#127909;', label: 'Video Meeting', description: 'Online customer video meeting', taskType: 'Meeting', action: 'Meeting', subtype: 'Video Meeting', outcomes: ['Done', 'Attempt'], evidenceRequired: true }
      ] : [
        { id: 'arrange-meeting', icon: '&#128197;', label: 'Arrange Meeting', description: 'Schedule a new meeting with the client', taskType: 'Meeting', action: 'Arrange Meeting', subtype: 'Arrange Meeting', outcomes: [] },
        { id: 'meet-client', icon: '&#128205;', label: 'Meet Client', description: 'Meet the client at the agreed time or location', taskType: 'Meeting', action: 'Arrange Meeting', subtype: 'Meet Client', outcomes: [] },
        { id: 'follow-up', icon: '&#8635;', label: 'Follow-up', description: 'Continue the meeting conversation', taskType: 'Meeting', action: 'Arrange Meeting', subtype: 'Follow-up', outcomes: [] },
        { id: 'not-interested-client', icon: '&#10005;', label: 'Not Interested', description: 'Close this opportunity with no future date or time', taskType: 'Meeting', action: 'Arrange Meeting', subtype: 'Not Interested Client', outcomes: ['Not Interested'], terminal: true }
      ]
    };
    if (!recent && simplifiedNext) {
      return [{
        ...meetingGroup,
        label: 'Next Task',
        sectionLabel: 'Choose next task',
        choices: meetingGroup.choices.map(choice => choice.terminal
          ? { ...choice, hideOutcomes: true }
          : choice)
      }];
    }
    const groups = [
      { key: 'Call', label: 'Call', icon: '&#9742;', choices: callChoices(recent) },
      meetingGroup,
      { key: 'Message', label: 'Message', icon: '&#9993;', choices: messageChoices() }
    ];
    if (recent) groups.push({
      key: 'Closed Won', label: 'Closed Won', icon: '&#9733;', choices: [
        { id: 'closed-won', icon: '&#9733;', label: 'Closed Won', description: 'Mark this opportunity as won', taskType: 'Closed Won', action: 'Close Opportunity', subtype: 'Closed Won', outcomes: ['Won'], terminal: true }
      ]
    });
    return groups;
  };
  const callNotAnsweredResults = new Set(['not answered', 'no answer', 'busy', 'wrong number', 'phone switched off', 'call rejected']);
  const autoRemarks = {
    Connected: 'Customer answered the call.', Interested: 'Customer answered the call and is interested in the property.',
    'Needs more details': 'Customer requested more details about the property.', 'Requested site visit': 'Customer requested a site visit.',
    'Asked to call later': 'Customer asked to be contacted later.', 'Payment-plan discussion': 'Customer wants to discuss the payment plan.',
    'Not Interested': 'Customer confirmed they are not interested at this time.', 'Not Answered': 'Customer did not answer the call.',
    'No answer': 'Customer did not answer the call.', Busy: 'Customer was busy and could not take the call.',
    'Wrong Number': 'The supplied number is not the correct customer number.', 'Phone switched off': 'Customer phone was switched off when called.',
    'Call rejected': 'Customer rejected the call.', Done: 'The customer meeting was completed.',
    Attempt: 'The customer meeting was attempted but not completed.', Won: 'The opportunity was successfully closed won.',
    Sent: 'Message was sent to the customer.', Delivered: 'Message was delivered to the customer.', Read: 'Customer read the message.',
    Opened: 'Customer opened the email.', 'Customer replied': 'Customer replied to the message.', 'No reply': 'No reply was received from the customer.',
    Failed: 'The message failed to send.', 'Delivery failed': 'The message could not be delivered.', Bounced: 'The email bounced and was not delivered.',
    'Sent/shared': 'Catalogue was shared with the customer.', 'Customer requested details': 'Customer requested more project or catalogue details.',
    'Not delivered': 'The catalogue could not be delivered.'
  };
  const exactChoice = (values, rawValue) => {
    const normalized = String(rawValue || '').trim().toLowerCase();
    return values.find(value => String(value).toLowerCase() === normalized) || '';
  };
  function groupForMode(mode, key, { simplifiedNext = false } = {}) {
    const groups = workflowGroups(mode, { simplifiedNext });
    return groups.find(group => group.key === key) || groups[0];
  }
  function neutralChoice(group, mode) {
    return {
      id: '', label: 'Choose a task', taskType: group.key,
      action: group.key === 'Meeting' ? (mode === 'next' ? 'Arrange Meeting' : 'Meeting') : group.key,
      subtype: '', channel: '', outcomes: [], evidenceRequired: false, terminal: false
    };
  }
  function choiceFor(group, choiceId, mode = 'recent') {
    return group.choices.find(choice => choice.id === choiceId) || neutralChoice(group, mode);
  }
  function workflowSelection(taskType, taskAction, taskSubtype, taskChannel, taskOutcome, { mode = 'recent', simplifiedNext = false, startUnselected = false } = {}) {
    const groups = workflowGroups(mode, { simplifiedNext });
    if (startUnselected) return { mode, group: null, choice: { ...neutralChoice(groups[0], mode), taskType: '', action: '' }, outcome: '' };
    const canonical = taskDefinition(taskType).label;
    let group = groups.find(item => item.key === canonical) || groups.find(item => item.key === 'Meeting') || groups[0];
    let choice = neutralChoice(group, mode);
    if (canonical === 'Call') {
      const subtype = String(taskSubtype || '').trim().toLowerCase();
      const result = String(taskOutcome || '').trim().toLowerCase();
      const choiceId = subtype === 'not answered' || (!subtype && callNotAnsweredResults.has(result)) ? 'not-answered'
        : subtype === 'answered' || (!subtype && result) ? 'answered' : '';
      if (choiceId) choice = group.choices.find(item => item.id === choiceId) || choice;
    } else if (canonical === 'Message') {
      const channel = String(taskChannel || taskSubtype || '').trim().toLowerCase();
      choice = group.choices.find(item => String(item.channel || '').toLowerCase() === channel) || choice;
    } else if (canonical === 'Meeting') {
      const rawSubtype = String(taskSubtype || '').trim().toLowerCase();
      choice = group.choices.find(item => String(item.subtype).toLowerCase() === rawSubtype)
        || (mode === 'next' && String(taskOutcome).toLowerCase() === 'not interested' ? group.choices.find(item => item.terminal) : null)
        || choice;
    } else if (canonical === 'Closed Won') {
      choice = group.choices[0] || choice;
    }
    const deterministicOutcome = choice.terminal && (choice.outcomes || []).length === 1 ? choice.outcomes[0] : '';
    const outcome = exactChoice(choice.outcomes || [], taskOutcome) || deterministicOutcome;
    return { mode, group, choice, outcome };
  }
  const selectionRemark = selection => {
    const { choice, outcome } = selection;
    if (choice.taskType === 'Message') return outcome ? (messageFormat().messagePrefix?.(choice.channel, outcome) || autoRemarks[outcome] || '') : '';
    if (choice.terminal && outcome === 'Not Interested') return 'Customer was marked Not Interested.';
    if (choice.taskType === 'Meeting' && choice.subtype && outcome) return `${choice.subtype} meeting: ${autoRemarks[outcome] || outcome}`;
    if (choice.taskType === 'Meeting' && choice.action === 'Arrange Meeting' && choice.subtype === 'Arrange Meeting') return 'A new client meeting was arranged.';
    if (choice.taskType === 'Meeting' && choice.action === 'Arrange Meeting' && choice.subtype === 'Meet Client') return 'Meeting with the client was arranged.';
    if (choice.taskType === 'Meeting' && choice.action === 'Arrange Meeting' && choice.subtype === 'Follow-up') return 'Meeting follow-up was scheduled.';
    return autoRemarks[outcome] || '';
  };
  const hiddenTaskInputs = selection => {
    const apiType = legacyType(selection.choice.taskType, selection.choice.channel || '');
    return `<input type="hidden" name="task_type" value="${escape(selection.choice.taskType)}" data-followup-task-type />
      <input type="hidden" name="task_action" value="${escape(selection.choice.action || '')}" data-followup-task-action />
      <input type="hidden" name="task_subtype" value="${escape(selection.choice.subtype || '')}" data-followup-task-subtype />
      <input type="hidden" name="task_channel" value="${escape(selection.choice.channel || '')}" data-followup-task-channel />
      <input type="hidden" name="task_outcome" value="${escape(selection.outcome)}" data-followup-task-outcome />
      <input type="hidden" name="type" value="${escape(apiType)}" data-followup-legacy-type />
      <input type="hidden" name="follow_up_type" value="${escape(apiType)}" data-followup-legacy-follow-up-type />`;
  };
  function workflowPanel(group, selection) {
    const selectedGroup = group.key === selection.group?.key;
    const cards = group.choices.map((choice, index) => {
      const selected = selectedGroup && choice.id === selection.choice.id;
      const tabbable = selectedGroup && (selected || (!selection.choice.id && index === 0));
      return `<button type="button" class="followup-choice-card ${selected ? 'is-selected' : ''} ${choice.terminal ? 'is-terminal' : ''}" role="radio" tabindex="${tabbable ? '0' : '-1'}" aria-checked="${selected}" aria-pressed="${selected}" data-followup-choice-id="${escape(choice.id)}" data-task-type="${escape(choice.taskType)}" data-task-action="${escape(choice.action || '')}" data-task-subtype="${escape(choice.subtype || '')}" data-task-channel="${escape(choice.channel || '')}"><span class="followup-choice-icon" aria-hidden="true">${choice.icon}</span><strong>${escape(choice.label)}</strong><small>${escape(choice.description)}</small></button>`;
    }).join('');
    const results = group.choices.map(choice => {
      if (choice.hideOutcomes || !(choice.outcomes || []).length) return '';
      const active = selectedGroup && choice.id === selection.choice.id;
      return `<div class="followup-workflow-fields" data-followup-result-set="${escape(choice.id)}" ${active ? '' : 'hidden'}><span class="followup-section-label">${escape(choice.label)} result</span><div class="followup-choice-chips" role="radiogroup" aria-label="${escape(choice.label)} result">${choice.outcomes.map((outcome, index) => { const selected = active && outcome === selection.outcome; const tabbable = active && (selected || (!selection.outcome && index === 0)); return `<button type="button" class="followup-choice-chip ${selected ? 'is-selected' : ''} ${outcome === 'Not Interested' ? 'is-terminal' : ''}" role="radio" tabindex="${tabbable ? '0' : '-1'}" aria-checked="${selected}" aria-pressed="${selected}" data-followup-choice-field="task_outcome" data-followup-choice-value="${escape(outcome)}">${escape(outcome)}</button>`; }).join('')}</div></div>`;
    }).join('');
    return `<section class="followup-workflow-panel" data-followup-workflow-panel="${escape(group.key)}" ${selectedGroup ? '' : 'hidden'}><span class="followup-section-label" data-followup-choice-heading>${escape(group.sectionLabel || (selectedGroup && selection.choice.id ? selection.choice.label : `Choose ${group.label} task`))}</span><div class="followup-choice-grid ${group.choices.length === 4 ? 'is-four-column' : group.choices.length > 2 ? 'is-three-column' : ''}" role="radiogroup" aria-label="${escape(group.label)} action">${cards}</div>${results}</section>`;
  }
  function evidenceField(selection) {
    if (selection.mode !== 'recent') return '';
    const required = Boolean(selection.choice.evidenceRequired);
    return `<div class="followup-evidence-field" data-followup-evidence-field ${required ? '' : 'hidden'}><div class="followup-evidence-head"><span class="followup-section-label">Meeting evidence <strong>Required</strong></span><small>Attach one JPG, PNG, or WebP image (maximum 5 MB).</small></div><label class="followup-evidence-drop"><input name="task_evidence" type="file" accept="image/jpeg,image/png,image/webp" data-followup-evidence-input ${required ? 'required' : ''} /><span>Choose meeting image</span></label><div class="followup-evidence-preview" data-followup-evidence-preview hidden><img alt="Selected meeting evidence preview" data-followup-evidence-image /><span data-followup-evidence-name></span><button type="button" class="table-action" data-followup-evidence-remove>Remove</button></div></div>`;
  }
  function taskFields({ taskType = 'Meeting', taskAction = '', taskSubtype = '', taskChannel = '', taskOutcome = '', mode = 'recent', simplifiedNext = false, startUnselected = false } = {}) {
    const selection = workflowSelection(taskType, taskAction, taskSubtype, taskChannel, taskOutcome, { mode, simplifiedNext, startUnselected });
    const groups = workflowGroups(mode, { simplifiedNext });
    const taskTabs = simplifiedNext ? '' : `<div class="followup-workflow-tabs ${groups.length === 4 ? 'is-four-column' : 'is-three-column'}" role="radiogroup" aria-label="Activity type">${groups.map((group, index) => { const selected = group.key === selection.group?.key; return `<button type="button" class="followup-workflow-tab ${selected ? 'is-selected' : ''}" role="radio" tabindex="${selected || (!selection.group && index === 0) ? '0' : '-1'}" aria-checked="${selected}" aria-pressed="${selected}" data-followup-workflow-type="${escape(group.key)}"><span aria-hidden="true">${group.icon}</span><strong>${escape(group.label)}</strong></button>`; }).join('')}</div>`;
    return `<div class="followup-task-fields followup-workflow-fields" data-followup-task-fields data-followup-mode="${escape(mode)}" data-followup-simplified-next="${simplifiedNext}">${hiddenTaskInputs(selection)}
      ${taskTabs}
      ${groups.map(group => workflowPanel(group, selection)).join('')}
      ${evidenceField(selection)}
    </div>`;
  }
  function formatSelectionNote(selection, rawNote = '') {
    const current = String(rawNote || '').trim();
    const base = selection.choice.id ? selectionRemark(selection) : '';
    if (!selection.choice.id) return current;
    const remarks = messageFormat().extractSalesRemarks?.(current) ?? current;
    if (!base) return `Sales Remarks:${remarks ? ` ${String(remarks).trim()}` : ''}`;
    return `${base}\nSales Remarks:${remarks ? ` ${String(remarks).trim()}` : ''}`;
  }
  function noteEditor({ taskType = 'Meeting', taskAction = '', taskSubtype = '', taskChannel = '', taskOutcome = '', note = '', recent = false, mode = recent ? 'recent' : 'next', autoRemark = '' } = {}) {
    const selection = workflowSelection(taskType, taskAction, taskSubtype, taskChannel, taskOutcome, { mode });
    const generated = formatSelectionNote(selection, note || autoRemark);
    const value = generated || note || autoRemark || '';
    const placeholder = recent ? 'Add or edit the recent task remarks...' : 'Add details about the next task...';
    return `<div class="form-field followup-note-editor" data-followup-note-editor><label><span data-followup-note-label>Remarks</span><textarea name="note" rows="4" maxlength="2000" required placeholder="${escape(placeholder)}" data-followup-note-mode="remarks" data-followup-auto-remark="${escape(generated)}">${escape(value)}</textarea></label></div>`;
  }
  function normalizeTaskNote(form, rawNote = '') {
    const context = {
      task_type: form?.querySelector('[data-followup-task-type]')?.value || '',
      task_subtype: form?.querySelector('[data-followup-task-subtype]')?.value || '',
      task_channel: form?.querySelector('[data-followup-task-channel]')?.value || '',
      task_outcome: form?.querySelector('[data-followup-task-outcome]')?.value || ''
    };
    const root = form?.querySelector('[data-followup-task-fields]');
    if (root?.dataset.followupSimplifiedNext === 'true' && form?.querySelector('[data-followup-generated-next-note]')) return String(rawNote || '').trim();
    const selection = workflowSelection(context.task_type, '', context.task_subtype, context.task_channel, context.task_outcome, { mode: root?.dataset.followupMode || 'recent' });
    return formatSelectionNote(selection, rawNote);
  }
  function setScheduleFields(form, date, time) {
    const dateInput = form?.querySelector('[name="next_due_date"]');
    const timeInput = form?.querySelector('[name="next_due_time"]');
    if (dateInput) dateInput.value = date;
    if (timeInput) timeInput.value = time;
  }
  function fields({ contacted = false, callNote = false, closed = false } = {}) {
    if (closed) return noteFields() + '<input type="hidden" name="next_followup_days" value="none" /><input type="hidden" name="customer_contacted" value="false" /><p class="form-hint">This opportunity is Not Interested. Notes and history remain available.</p>';
    return `<div class="form-field"><label>${callNote ? 'Call note / customer response' : 'Note'}<textarea name="note" rows="4" maxlength="2000" required placeholder="What did the customer say? What happens next?"></textarea></label></div>${noteTemplateMarkup()}
      ${contacted ? '<input type="hidden" name="customer_contacted" value="true" />' : '<div class="form-field"><label>Activity type<select name="customer_contacted"><option value="false">Internal note</option><option value="true">Customer contacted</option></select></label></div>'}
      <div class="form-grid"><div class="form-field"><label>Next contact<select name="next_followup_days" data-next-contact><option value="today">Later today</option><option value="1">Tomorrow</option><option value="2" selected>In 2 days</option><option value="3">In 3 days</option><option value="5">In 5 days</option><option value="7">In 7 days</option><option value="10">In 10 days</option><option value="custom">Choose a date</option><option value="none">No next follow-up</option></select></label></div><div class="form-field" data-next-contact-time><label>Time (Pakistan)<input name="next_due_time" type="time" value="10:00" required /></label></div><div class="form-field" data-next-contact-date hidden><label>Next contact date<input name="next_due_date" type="date" disabled /></label></div></div>`;
  }
  // Record creation/edit timestamps and scheduled task remarks are not proof
  // of recorded customer activity. Keep history and the task editor unchanged.
  const emptyActivityDescriptions = new Set([
    '', '-', '—', 'no activity', 'no activity yet', 'no activity recorded',
    'no activity has been recorded yet', 'no customer activity has been recorded yet',
    'none', 'not available'
  ]);
  const activityText = value => {
    const text = typeof value === 'string' ? value.trim() : '';
    return emptyActivityDescriptions.has(text.replace(/[.!]+$/, '').toLowerCase()) ? '' : text;
  };
  const activityInstant = value => {
    // An API activity timestamp must identify an instant, not a bare local
    // calendar date or an unqualified local time.
    if (!(value instanceof Date) && (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(value.trim()))) return null;
    const instant = new Date(value);
    return Number.isFinite(instant.getTime()) ? instant : null;
  };
  function activityDetails(item = {}) {
    const description = activityText(item.last_activity_description) || activityText(item.last_activity);
    const type = activityText(item.last_activity_type);
    const actor = activityText(item.last_activity_by);
    let instant = activityInstant(item.last_activity_at);
    const completed = activityInstant(item.completed_at);
    // A matching recorded completion also corroborates genuine historic task
    // activity; the completion time is never used as a substitute timestamp.
    const explicitEvent = Boolean(type || actor || item.last_activity_user_id || (description && completed && instant && completed.getTime() === instant.getTime()));
    const updated = activityInstant(item.updated_at);
    const created = activityInstant(item.created_at);
    const genericTimestamp = Boolean(instant && [updated, created].some(value => value && value.getTime() === instant.getTime()));
    const scheduledTask = Boolean(item.due_date || item.due_time || item.follow_up_type || item.task_type)
      && ['pending', 'overdue', 'rescheduled', 'missed', 'scheduled'].includes(String(item.lifecycle_status || item.status || '').trim().toLowerCase())
      && !item.completed_at;
    const plannedRemark = scheduledTask && !explicitEvent && (!instant || genericTimestamp)
      && description && description === activityText(item.notes);
    if ((!description && !explicitEvent) || plannedRemark) {
      return { hasActivity: false, description: 'No activity yet', actor: '', time: '', timestamp: null };
    }
    // Some legacy API serializers copy a generic timestamp into last_activity_at.
    // Without an event-identifying type/actor, do not label that timestamp as work.
    if (genericTimestamp && !explicitEvent) instant = null;
    const time = instant
      ? (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(instant) : instant.toLocaleString('en-US', { timeZone: 'Asia/Karachi', dateStyle: 'medium', timeStyle: 'short', hour12: true }))
      : '';
    return {
      hasActivity: true,
      description: description || type || 'Activity recorded',
      actor,
      time,
      timestamp: instant ? instant.getTime() : null
    };
  }
  function activity(item, { dateTimeOnly = false } = {}) {
    const details = activityDetails(item);
    if (dateTimeOnly) return details.time && details.timestamp !== null ? `<time datetime="${escape(new Date(details.timestamp).toISOString())}">${escape(details.time)}</time>` : '-';
    const metadata = [details.actor, details.time].filter(Boolean).join(' | ');
    return `<div class="followup-latest-response">${escape(details.description)}</div>${metadata ? `<div class="person-meta">${escape(metadata)}</div>` : ''}`;
  }
  function noteFields() {
    return `<div class="form-field"><label>Note<textarea name="note" rows="4" maxlength="2000" required placeholder="Add a useful detail about this customer."></textarea></label></div>${noteTemplateMarkup()}<input type="hidden" name="customer_contacted" value="false" /><input type="hidden" name="next_followup_days" value="none" />`;
  }
  function scheduleFields({ dueDate = '', dueTime = '10:00', minDate = '', temperature = '', taskType = 'Meeting', taskAction = '', taskSubtype = '', taskChannel = '', taskOutcome = '', note = '', showTemperature = true, simplifiedNext = false } = {}) {
    const selection = workflowSelection(taskType, taskAction, taskSubtype, taskChannel, taskOutcome, { mode: 'next', simplifiedNext });
    const baseRemark = selectionRemark(selection);
    const initialNote = note || (baseRemark ? `${baseRemark}\nSales Remarks:` : 'Sales Remarks:');
    const temperatures = followUpConstants().temperatures || ['Very Hot', 'Hot', 'Moderate', 'Cold', 'Very Cold'];
    const temperatureToken = String(temperature || '').trim().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').toLowerCase();
    const selectedTemperature = temperatures.find(value => value.toLowerCase() === temperatureToken) || '';
    const terminal = Boolean(selection.choice.terminal);
    const noteField = simplifiedNext
      ? `<input type="hidden" name="note" value="${escape(baseRemark)}" data-followup-generated-next-note />`
      : noteEditor({ taskType, taskAction, taskSubtype, taskChannel, taskOutcome, note: initialNote, autoRemark: initialNote, mode: 'next' });
    const quickSchedule = simplifiedNext ? '' : '<div class="followup-quick-schedule" aria-label="Quick follow-up time"><button type="button" class="table-action" data-followup-quick="30">In 30 minutes</button><button type="button" class="table-action" data-followup-quick="60">In 1 hour</button><button type="button" class="table-action" data-followup-quick="today">Later today</button><button type="button" class="table-action" data-followup-quick="tomorrow">Tomorrow</button></div>';
    return `${taskFields({ taskType, taskAction, taskSubtype, taskChannel, taskOutcome, mode: 'next', simplifiedNext })}${noteField}
      <input type="hidden" name="customer_contacted" value="true" /><input type="hidden" name="next_followup_days" value="custom" />
      <div data-followup-next-schedule ${terminal ? 'hidden' : ''}>${quickSchedule}
      <div class="form-grid"><div class="form-field"><label>Next contact date<input name="next_due_date" type="date" value="${escape(dueDate)}" min="${escape(minDate)}" ${terminal ? 'disabled' : 'required'} /></label></div><div class="form-field"><label>Time (Pakistan)<input name="next_due_time" type="time" value="${escape(dueTime)}" ${terminal ? 'disabled' : 'required'} /></label></div></div></div>
      ${showTemperature ? `<div class="form-field followup-temperature-field"><span class="followup-status-tag-label">Lead temperature</span><input type="hidden" name="temperature" value="${escape(selectedTemperature)}" data-followup-temperature-input /><div class="followup-choice-chips" role="radiogroup" aria-label="Lead temperature, highest priority first">${temperatures.map((value, index) => `<button type="button" class="followup-choice-chip temperature-${escape(value.toLowerCase().replace(/\s+/g, '-'))} ${selectedTemperature === value ? 'is-selected' : ''}" role="radio" tabindex="${selectedTemperature === value || (!selectedTemperature && index === 0) ? '0' : '-1'}" aria-checked="${selectedTemperature === value}" aria-pressed="${selectedTemperature === value}" data-followup-temperature="${escape(value)}">${escape(value)}</button>`).join('')}</div><small class="form-hint">Highest priority first. Choose one temperature; it does not change the lead lifecycle status.</small></div>` : ''}`;
  }
  const setPressed = (element, selected) => {
    element.classList.toggle('is-selected', selected);
    element.setAttribute('aria-pressed', String(selected));
    if (element.getAttribute('role') === 'radio') {
      element.setAttribute('aria-checked', String(selected));
      element.setAttribute('tabindex', selected ? '0' : '-1');
    }
  };
  function applyBaseRemark(form, choice, outcome) {
    const generated = form?.querySelector('[data-followup-generated-next-note]');
    if (generated) {
      generated.value = selectionRemark({ choice, outcome });
      return;
    }
    const textarea = form?.querySelector('textarea[name="note"]');
    if (!textarea) return;
    const automatic = formatSelectionNote({ choice, outcome }, textarea.value);
    if (automatic) textarea.value = automatic;
    textarea.dataset.followupNoteMode = 'remarks';
    textarea.dataset.followupAutoRemark = automatic;
    textarea.dataset.followupTemplate = '';
  }
  function syncEvidence(form, choice, mode) {
    const field = form?.querySelector('[data-followup-evidence-field]');
    const input = field?.querySelector('[data-followup-evidence-input]');
    if (!field || !input) return;
    const required = mode === 'recent' && Boolean(choice.evidenceRequired);
    field.hidden = !required;
    input.required = required;
    if (!required && input.value) {
      input.value = '';
      const preview = field.querySelector('[data-followup-evidence-preview]');
      if (preview) preview.hidden = true;
      const image = field.querySelector('[data-followup-evidence-image]');
      image?.removeAttribute?.('src');
    }
  }
  function syncSchedule(form, choice, mode) {
    if (mode !== 'next') {
      const centre = form?.closest?.('[data-followup-drawer-screen="task"]');
      const nextPanel = centre?.querySelector?.('[data-followup-next-panel]');
      const selectedOutcome = form?.querySelector?.('[data-followup-task-outcome]')?.value || '';
      const terminal = choice.taskType === 'Closed Won' || selectedOutcome === 'Not Interested';
      if (nextPanel) nextPanel.hidden = terminal;
      nextPanel?.querySelectorAll?.('input,textarea,button,select')?.forEach(field => {
        const temperatureField = field.matches?.('[data-followup-temperature-input], [data-followup-temperature]') || field.closest?.('.followup-temperature-field');
        field.disabled = terminal && !temperatureField;
      });
      return;
    }
    const schedule = form?.querySelector('[data-followup-next-schedule]');
    if (!schedule) return;
    const terminal = Boolean(choice.terminal);
    schedule.hidden = terminal;
    schedule.querySelectorAll('input').forEach(input => {
      input.disabled = terminal;
      input.required = !terminal;
    });
  }
  function selectWorkflow(form, groupKey, choiceId, requestedOutcome, { applyRemark = false } = {}) {
    const root = form?.querySelector('[data-followup-task-fields]');
    if (!root) return;
    const mode = root.dataset.followupMode || 'recent';
    const simplifiedNext = root.dataset.followupSimplifiedNext === 'true';
    const group = groupForMode(mode, groupKey, { simplifiedNext });
    const choice = choiceFor(group, choiceId, mode);
    const deterministicOutcome = choice.terminal && (choice.outcomes || []).length === 1 ? choice.outcomes[0] : '';
    const outcome = exactChoice(choice.outcomes || [], requestedOutcome) || deterministicOutcome;
    root.querySelectorAll('[data-followup-workflow-type]').forEach(button => setPressed(button, button.dataset.followupWorkflowType === group.key));
    root.querySelectorAll('[data-followup-workflow-panel]').forEach(panel => {
      const activePanel = panel.dataset.followupWorkflowPanel === group.key;
      panel.hidden = !activePanel;
      if (!activePanel) return;
      const choiceButtons = [...panel.querySelectorAll('[data-followup-choice-id]')];
      choiceButtons.forEach(button => setPressed(button, button.dataset.followupChoiceId === choice.id));
      if (!choice.id) choiceButtons[0]?.setAttribute('tabindex', '0');
      panel.querySelectorAll('[data-followup-result-set]').forEach(resultSet => {
        const activeResult = resultSet.dataset.followupResultSet === choice.id;
        resultSet.hidden = !activeResult;
        const resultButtons = [...resultSet.querySelectorAll('[data-followup-choice-field="task_outcome"]')];
        resultButtons.forEach(button => setPressed(button, activeResult && button.dataset.followupChoiceValue === outcome));
        if (activeResult && !outcome) resultButtons[0]?.setAttribute('tabindex', '0');
      });
    });
    const values = {
      '[data-followup-task-type]': choice.taskType,
      '[data-followup-task-action]': choice.action || '',
      '[data-followup-task-subtype]': choice.subtype || '',
      '[data-followup-task-channel]': choice.channel || '',
      '[data-followup-task-outcome]': outcome,
      '[data-followup-legacy-type]': legacyType(choice.taskType, choice.channel || ''),
      '[data-followup-legacy-follow-up-type]': legacyType(choice.taskType, choice.channel || '')
    };
    Object.entries(values).forEach(([selector, value]) => { const field = root.querySelector(selector); if (field) field.value = value; });
    const heading = form.closest?.('.followup-task-panel')?.querySelector('[data-followup-task-heading]');
    if (heading) heading.textContent = mode === 'next' && simplifiedNext ? 'Next Task' : (mode === 'next' && choice.action === 'Arrange Meeting' ? 'Arrange Meeting' : choice.taskType);
    syncEvidence(form, choice, mode);
    syncSchedule(form, choice, mode);
    if (applyRemark) applyBaseRemark(form, choice, outcome);
  }
  function taskCentreStatus(message, focusTarget) {
    if (window.AureumFollowUpTaskCentreStatus?.show) {
      const handled = window.AureumFollowUpTaskCentreStatus.show(message, { focus: focusTarget });
      if (handled) return;
    }
    const localForm = focusTarget?.closest?.('form');
    let status = localForm?.querySelector?.('[data-followup-task-centre-status]') || document.querySelector?.('[data-followup-task-centre-status]');
    if (!status && localForm && document.createElement) {
      status = document.createElement('div');
      status.className = 'followup-task-centre-status';
      status.dataset.followupTaskCentreStatus = '';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-live', 'polite');
      localForm.append(status);
    }
    if (!status) return;
    status.textContent = String(message || '');
    status.hidden = !message;
    focusTarget?.focus?.();
  }
  function previewEvidence(file, image, target) {
    image?.removeAttribute?.('src');
    if (!file || !image || typeof FileReader !== 'function') return;
    const reader = new FileReader();
    reader.addEventListener?.('load', () => {
      if (target.files?.[0] === file && typeof reader.result === 'string') image.src = reader.result;
    });
    reader.addEventListener?.('error', () => taskCentreStatus('The meeting image preview could not be loaded. Choose another image.', target));
    reader.readAsDataURL(file);
  }
  document.addEventListener('change', event => {
    const target = event.target;
    if (target.matches('[data-followup-evidence-input]')) {
      const file = target.files?.[0];
      const field = target.closest('[data-followup-evidence-field]');
      const preview = field?.querySelector('[data-followup-evidence-preview]');
      const name = field?.querySelector('[data-followup-evidence-name]');
      const image = field?.querySelector('[data-followup-evidence-image]');
      const validTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
      if (file && (!validTypes.has(file.type) || file.size > 5 * 1024 * 1024)) {
        target.value = '';
        if (name) name.textContent = '';
        if (preview) preview.hidden = true;
        image?.removeAttribute?.('src');
        taskCentreStatus(file.size > 5 * 1024 * 1024 ? 'Meeting image must be 5 MB or smaller.' : 'Use a JPG, PNG, or WebP meeting image.', target);
        return;
      }
      if (name) name.textContent = file?.name || '';
      previewEvidence(file, image, target);
      if (preview) preview.hidden = !file;
      return;
    }
    if (!target.matches('[data-next-contact]')) return;
    const form = target.closest('form');
    const custom = target.value === 'custom'; const none = target.value === 'none';
    const date = form.querySelector('[data-next-contact-date]'); const time = form.querySelector('[data-next-contact-time]');
    date.hidden = !custom; date.querySelector('input').disabled = !custom; date.querySelector('input').required = custom;
    time.hidden = none; time.querySelector('input').disabled = none; time.querySelector('input').required = !none;
  });
  document.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
    const radio = event.target?.closest?.('[role="radio"]');
    const group = radio?.closest?.('[role="radiogroup"]');
    if (!radio || !group) return;
    const radios = [...group.querySelectorAll('[role="radio"]')].filter(item => !item.disabled && !item.closest?.('[hidden]'));
    if (!radios.length) return;
    const current = Math.max(0, radios.indexOf(radio));
    const backwards = ['ArrowLeft', 'ArrowUp'].includes(event.key);
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? radios.length - 1 : (current + (backwards ? -1 : 1) + radios.length) % radios.length;
    event.preventDefault();
    radios.forEach((item, index) => item.setAttribute('tabindex', index === nextIndex ? '0' : '-1'));
    radios[nextIndex].focus?.();
    radios[nextIndex].click?.();
  });
  document.addEventListener('click', event => {
    const workflowTab = event.target.closest('[data-followup-workflow-type]');
    if (workflowTab) {
      const form = workflowTab.closest('form');
      const mode = form?.querySelector('[data-followup-task-fields]')?.dataset.followupMode || 'recent';
      const group = groupForMode(mode, workflowTab.dataset.followupWorkflowType);
      selectWorkflow(form, group.key, '', '', { applyRemark: true });
      return;
    }
    const choiceButton = event.target.closest('[data-followup-choice-id]');
    if (choiceButton) {
      const form = choiceButton.closest('form');
      const mode = form?.querySelector('[data-followup-task-fields]')?.dataset.followupMode || 'recent';
      const panel = choiceButton.closest('[data-followup-workflow-panel]');
      const group = groupForMode(mode, panel?.dataset.followupWorkflowPanel);
      const choice = choiceFor(group, choiceButton.dataset.followupChoiceId, mode);
      const outcome = choice.terminal && (choice.outcomes || []).length === 1 ? choice.outcomes[0] : '';
      selectWorkflow(form, group.key, choice.id, outcome, { applyRemark: true });
      return;
    }
    const outcomeButton = event.target.closest('[data-followup-choice-field="task_outcome"]');
    if (outcomeButton) {
      const form = outcomeButton.closest('form');
      const panel = outcomeButton.closest('[data-followup-workflow-panel]');
      const resultSet = outcomeButton.closest('[data-followup-result-set]');
      selectWorkflow(form, panel?.dataset.followupWorkflowPanel, resultSet?.dataset.followupResultSet, outcomeButton.dataset.followupChoiceValue, { applyRemark: true });
      return;
    }
    const temperatureButton = event.target.closest('[data-followup-temperature]');
    if (temperatureButton) {
      const form = temperatureButton.closest('form');
      const input = form?.querySelector('[data-followup-temperature-input]');
      if (input) input.value = temperatureButton.dataset.followupTemperature;
      form?.querySelectorAll('[data-followup-temperature]').forEach(button => setPressed(button, button === temperatureButton));
      return;
    }
    const removeEvidence = event.target.closest('[data-followup-evidence-remove]');
    if (removeEvidence) {
      const field = removeEvidence.closest('[data-followup-evidence-field]');
      const input = field?.querySelector('[data-followup-evidence-input]');
      if (input) input.value = '';
      const preview = field?.querySelector('[data-followup-evidence-preview]');
      if (preview) preview.hidden = true;
      field?.querySelector('[data-followup-evidence-image]')?.removeAttribute?.('src');
      return;
    }
    const templateButton = event.target.closest('[data-followup-note-template]');
    if (templateButton) {
      const form = templateButton.closest('form');
      const textarea = form?.querySelector('textarea[name="note"]');
      const channel = templateButton.dataset.followupNoteTemplate || '';
      const template = templateButton.dataset.template || followUpConstants().noteTemplates?.[channel] || '';
      if (!textarea || !template) return;
      if (textarea.value.trim() && textarea.value !== (textarea.dataset.followupTemplate || '')) {
        taskCentreStatus('Your existing remarks were kept. Clear them before applying a template.', textarea);
        return;
      }
      const mode = form?.querySelector('[data-followup-task-fields]')?.dataset.followupMode || 'recent';
      const group = groupForMode(mode, 'Message');
      const choice = group.choices.find(item => item.channel === channel) || group.choices[0];
      selectWorkflow(form, group.key, choice.id, choice.outcomes[0]);
      textarea.value = template;
      textarea.dataset.followupTemplate = template;
      textarea.dataset.followupAutoRemark = template;
      textarea.focus?.();
      return;
    }
    const button = event.target.closest('[data-followup-quick]');
    if (!button) return;
    const form = button.closest('form');
    const today = window.AureumFollowUpDateUtils.todayInTimezone();
    let next;
    if (button.dataset.followupQuick === 'tomorrow') {
      next = scheduleParts(new Date(Date.now() + 24 * 60 * 60000)); next.time = '10:00';
    } else if (button.dataset.followupQuick === 'today') {
      next = roundedFutureParts(120);
      if (next.date !== today) { taskCentreStatus('There is not enough time remaining today. Choose tomorrow or another date.', form?.querySelector('[name="next_due_date"]')); return; }
    } else next = roundedFutureParts(Number(button.dataset.followupQuick) || 60);
    setScheduleFields(form, next.date, next.time);
    form?.querySelectorAll('[data-followup-quick]').forEach(item => item.classList.toggle('is-selected', item === button));
  });
  // The status drawer follows the same closure definition as the API. An
  // Invalid/active status never receives a previously typed closure reason.
  const closingStatus = status => window.AureumCRMStatusTags?.isClosingStatus?.(status) ?? ['Not Interested', 'Closed Won'].includes(status);
  const closureReasonPlaceholder = status => `Closure reason (default: ${status})`;
  const closureReasonHint = status => `${status} closes this opportunity and cancels its pending follow-ups. Choose an active status to reactivate; cancelled follow-ups stay cancelled.`;
  function closureReasonField(status) {
    const visible = closingStatus(status);
    return `<input name="closure_reason" maxlength="1000" aria-label="Closure reason (optional)" placeholder="${visible ? escape(closureReasonPlaceholder(status)) : 'Closure reason'}"${visible ? '' : ' hidden disabled'} />`;
  }
  function closureReasonHintField(status) {
    const visible = closingStatus(status);
    return `<p class="form-hint" data-closure-reason-hint${visible ? '' : ' hidden'}>${visible ? escape(closureReasonHint(status)) : ''}</p>`;
  }
  function syncClosureReason(form, status) {
    const input = form.querySelector('[name="closure_reason"]');
    if (!input) return;
    const visible = closingStatus(status);
    input.value = '';
    input.hidden = !visible;
    input.disabled = !visible;
    input.placeholder = visible ? closureReasonPlaceholder(status) : 'Closure reason';
    const hint = form.querySelector('[data-closure-reason-hint]');
    if (hint) { hint.hidden = !visible; hint.textContent = visible ? closureReasonHint(status) : ''; }
  }
  function statusChangePayload(data) {
    const payload = { ...data };
    const reason = String(payload.closure_reason || '').trim();
    if (closingStatus(payload.status) && reason) payload.closure_reason = reason;
    else delete payload.closure_reason;
    return payload;
  }
  window.AureumFollowUpNoteUI = { fields, activity, activityDetails, noteFields, scheduleFields, taskFields, noteEditor, normalizeTaskNote, legacyType, workflowGroups, closureReasonField, closureReasonHintField, syncClosureReason, statusChangePayload };
}());
