(function () {
  const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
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
  const followUpConstants = () => window.AureumFollowUpConstants || {};
  const messageFormat = () => window.AureumFollowUpMessageFormat || {};
  const taskDefinitions = () => followUpConstants().taskTypes || [];
  const taskDefinition = label => taskDefinitions().find(item => item.label === label) || taskDefinitions().find(item => item.label === 'Follow-ups') || { label: 'Follow-ups', legacyValue: 'General Follow-up', subtypes: ['Follow-ups'], outcomes: [] };
  const legacyType = (label, channel = '') => {
    if (label === 'Message' && channel) return channel === 'Catalogue' ? 'Catalogue sent' : channel;
    return taskDefinition(label).legacyValue || 'General Follow-up';
  };
  const options = (values, selected = '', emptyLabel = '') => `${emptyLabel ? `<option value="">${escape(emptyLabel)}</option>` : ''}${values.map(value => `<option value="${escape(value)}" ${value === selected ? 'selected' : ''}>${escape(value)}</option>`).join('')}`;
  const noteTemplateMarkup = () => {
    const templates = followUpConstants().noteTemplates || {};
    return `<div class="followup-note-templates history-note-templates" aria-label="Prefilled note templates">${Object.entries(templates).map(([channelName, template]) => `<button type="button" class="table-action" data-followup-note-template="${escape(channelName)}" data-template="${escape(template)}">${escape(channelName)}</button>`).join('')}</div>`;
  };

  const workflowGroups = () => [
    {
      key: 'Call', label: 'Call', icon: '&#9742;', choices: [
        { id: 'answered', icon: '&#9742;', label: 'Answered', description: 'Customer picked up the call', taskType: 'Call', subtype: 'Answered', outcomes: ['Connected', 'Interested', 'Needs more details', 'Requested site visit', 'Asked to call later', 'Payment-plan discussion', 'Not Interested'] },
        { id: 'not-answered', icon: '&#9742;', label: 'Not answered', description: 'Customer did not pick up', taskType: 'Call', subtype: 'Not answered', outcomes: ['Not Answered', 'No answer', 'Busy', 'Wrong Number', 'Phone switched off', 'Call rejected'] }
      ]
    },
    {
      key: 'Meeting', label: 'Meeting', icon: '&#128101;', choices: [
        { id: 'arrange-meeting', icon: '&#128197;', label: 'Arrange meeting', description: 'Plan the next customer meeting', taskType: 'Arrange meeting', subtype: 'Arrange meeting', outcomes: ['Done', 'Attempt', 'Rescheduled', 'Cancelled'] },
        { id: 'meet-client', icon: '&#128205;', label: 'Meet client', description: 'Plan an outdoor, company, or project-site visit', taskType: 'Meet client', subtype: 'Meet client', outcomes: ['Customer unavailable', 'Visit completed', 'Customer no-show', 'Not Interested'] }
      ]
    },
    {
      key: 'Message', label: 'Message', icon: '&#9993;', choices: [
        { id: 'whatsapp', icon: '&#128172;', label: 'WhatsApp', description: 'Send or record a WhatsApp message', taskType: 'Message', subtype: 'WhatsApp', channel: 'WhatsApp', outcomes: ['Sent', 'Delivered', 'Read', 'Customer replied', 'No reply', 'Failed'] },
        { id: 'sms', icon: '&#128172;', label: 'SMS', description: 'Send or record an SMS', taskType: 'Message', subtype: 'SMS', channel: 'SMS', outcomes: ['Sent', 'Delivered', 'Customer replied', 'No reply', 'Delivery failed'] },
        { id: 'email', icon: '&#9993;', label: 'Email', description: 'Send or record an email', taskType: 'Message', subtype: 'Email', channel: 'Email', outcomes: ['Sent', 'Opened', 'Customer replied', 'No reply', 'Bounced'] },
        { id: 'catalogue', icon: '&#128196;', label: 'Catalogue', description: 'Share project or unit details', taskType: 'Message', subtype: 'Catalogue', channel: 'Catalogue', outcomes: ['Sent/shared', 'Customer requested details', 'Customer replied', 'Not delivered'] }
      ]
    },
    {
      key: 'Follow-up', label: 'Follow-up', icon: '&#8635;', choices: [
        { id: 'follow-ups', icon: '&#8635;', label: 'Follow-ups', description: 'Continue the customer conversation', taskType: 'Follow-ups', subtype: 'Follow-ups', outcomes: ['Contacted', 'Needs more details', 'Asked to call later', 'Rescheduled'] }
      ]
    }
  ];
  const callNotAnsweredResults = new Set(['not answered', 'no answer', 'busy', 'wrong number', 'phone switched off', 'call rejected']);
  const autoRemarks = {
    Connected: 'Customer answered the call.',
    Interested: 'Customer answered the call and is interested in the property.',
    'Needs more details': 'Customer requested more details about the property.',
    'Requested site visit': 'Customer requested a site visit.',
    'Asked to call later': 'Customer asked to be contacted later.',
    'Payment-plan discussion': 'Customer wants to discuss the payment plan.',
    'Not Interested': 'Customer confirmed they are not interested at this time.',
    'Not Answered': 'Customer did not answer the call.',
    'No answer': 'Customer did not answer the call.',
    Busy: 'Customer was busy and could not take the call.',
    'Wrong Number': 'The supplied number is not the correct customer number.',
    'Phone switched off': 'Customer phone was switched off when called.',
    'Call rejected': 'Customer rejected the call.',
    Done: 'The customer meeting was completed successfully.',
    Attempt: 'The customer meeting was attempted but not completed.',
    Rescheduled: 'The task was rescheduled.',
    Cancelled: 'The task was cancelled.',
    'Customer unavailable': 'Customer was unavailable for the visit.',
    'Visit completed': 'Customer visit was completed successfully.',
    'Customer no-show': 'Customer did not arrive for the planned visit.',
    Sent: 'Message was sent to the customer.',
    Delivered: 'Message was delivered to the customer.',
    Read: 'Customer read the message.',
    Opened: 'Customer opened the email.',
    'Customer replied': 'Customer replied to the message.',
    'No reply': 'No reply was received from the customer.',
    Failed: 'The message failed to send.',
    'Delivery failed': 'The message could not be delivered.',
    Bounced: 'The email bounced and was not delivered.',
    'Sent/shared': 'Catalogue was shared with the customer.',
    'Customer requested details': 'Customer requested more project or catalogue details.',
    'Not delivered': 'The catalogue could not be delivered.',
    Contacted: 'Customer was contacted for the planned follow-up.'
  };
  const workflowRemarks = {
    answered: {
      Connected: 'Customer answered the call.',
      Interested: 'Customer answered the call and is interested in the property.',
      'Needs more details': 'Customer answered the call and requested more property details.',
      'Requested site visit': 'Customer answered the call and requested a site visit.',
      'Asked to call later': 'Customer answered the call and asked to be contacted later.',
      'Payment-plan discussion': 'Customer answered the call and wants to discuss the payment plan.',
      'Not Interested': 'Customer answered the call and is not interested at this time.'
    },
    'not-answered': {
      'Not Answered': 'Customer did not answer the call.',
      'No answer': 'Customer did not answer the call.',
      Busy: 'Customer was busy and could not take the call.',
      'Wrong Number': 'The supplied number is not the correct customer number.',
      'Phone switched off': 'Customer phone was switched off when called.',
      'Call rejected': 'Customer rejected the call.'
    },
    'arrange-meeting': {
      Done: 'The customer meeting was completed successfully.',
      Attempt: 'The customer meeting was attempted but not completed.',
      Rescheduled: 'The customer meeting was rescheduled.',
      Cancelled: 'The customer meeting was cancelled.'
    },
    'meet-client': {
      'Customer unavailable': 'Customer was unavailable for the planned client visit.',
      'Visit completed': 'Customer visited the Aureum company or project site successfully.',
      'Customer no-show': 'Customer did not arrive for the planned client visit.',
      'Not Interested': 'Customer confirmed they are not interested after the client visit.'
    },
    whatsapp: {
      Sent: 'WhatsApp message was sent to the customer via WhatsApp.',
      Delivered: 'WhatsApp message was delivered to the customer.',
      Read: 'Customer read the WhatsApp message.',
      'Customer replied': 'Customer replied on WhatsApp.',
      'No reply': 'No reply was received on WhatsApp.',
      Failed: 'WhatsApp message failed to send.'
    },
    sms: {
      Sent: 'SMS was sent to the customer via SMS.',
      Delivered: 'SMS was delivered to the customer.',
      'Customer replied': 'Customer replied to the SMS.',
      'No reply': 'No reply was received to the SMS.',
      'Delivery failed': 'SMS could not be delivered to the customer.'
    },
    email: {
      Sent: 'Email was sent to the customer.',
      Opened: 'Customer opened the email.',
      'Customer replied': 'Customer replied to the email.',
      'No reply': 'No reply was received by email.',
      Bounced: 'The email bounced and was not delivered.'
    },
    catalogue: {
      'Sent/shared': 'Catalogue was shared with the customer.',
      'Customer requested details': 'Customer requested more catalogue details.',
      'Customer replied': 'Customer replied after receiving the catalogue.',
      'Not delivered': 'The catalogue could not be delivered to the customer.'
    }
  };
  const exactChoice = (values, rawValue) => {
    const normalized = String(rawValue || '').trim().toLowerCase();
    return values.find(value => String(value).toLowerCase() === normalized) || '';
  };
  const selectableOutcomes = (choice, allowTerminalOutcome = true) => allowTerminalOutcome
    ? choice.outcomes
    : choice.outcomes.filter(outcome => outcome !== 'Not Interested');
  function workflowSelection(taskType, taskSubtype, taskChannel, taskOutcome, { allowTerminalOutcome = true } = {}) {
    const groups = workflowGroups();
    const canonical = taskDefinition(taskType).label;
    let group = groups.find(item => item.key === 'Follow-up');
    let choice = group.choices[0];
    if (canonical === 'Call') {
      group = groups.find(item => item.key === 'Call');
      const result = String(taskOutcome || taskSubtype || '').trim().toLowerCase();
      choice = group.choices.find(item => item.id === (callNotAnsweredResults.has(result) ? 'not-answered' : 'answered'));
    } else if (canonical === 'Message') {
      group = groups.find(item => item.key === 'Message');
      const channel = String(taskChannel || taskSubtype || '').trim().toLowerCase();
      choice = group.choices.find(item => item.channel?.toLowerCase() === channel) || group.choices[0];
    } else if (canonical === 'Arrange meeting' || canonical === 'Meet client') {
      group = groups.find(item => item.key === 'Meeting');
      choice = group.choices.find(item => item.taskType === canonical) || group.choices[0];
    }
    const outcomes = selectableOutcomes(choice, allowTerminalOutcome);
    const outcome = exactChoice(outcomes, taskOutcome || taskSubtype) || outcomes[0] || '';
    return { group, choice, outcome, allowTerminalOutcome };
  }
  const selectionRemark = selection => selection.choice?.taskType === 'Message'
    ? messageFormat().messagePrefix?.(selection.choice.channel, selection.outcome) || workflowRemarks[selection.choice?.id]?.[selection.outcome] || autoRemarks[selection.outcome] || ''
    : workflowRemarks[selection.choice?.id]?.[selection.outcome] || autoRemarks[selection.outcome] || '';
  const hiddenTaskInputs = selection => {
    const apiType = legacyType(selection.choice.taskType, selection.choice.channel || '');
    return `<input type="hidden" name="task_type" value="${escape(selection.choice.taskType)}" data-followup-task-type />
      <input type="hidden" name="task_subtype" value="${escape(selection.choice.subtype)}" data-followup-task-subtype />
      <input type="hidden" name="task_channel" value="${escape(selection.choice.channel || '')}" data-followup-task-channel />
      <input type="hidden" name="task_outcome" value="${escape(selection.outcome)}" data-followup-task-outcome />
      <input type="hidden" name="type" value="${escape(apiType)}" data-followup-legacy-type />
      <input type="hidden" name="follow_up_type" value="${escape(apiType)}" data-followup-legacy-follow-up-type />`;
  };
  function workflowPanel(group, selection) {
    const selectedGroup = group.key === selection.group.key;
    const cards = group.choices.map(choice => `<button type="button" class="followup-choice-card ${selectedGroup && choice.id === selection.choice.id ? 'is-selected' : ''}" role="radio" aria-checked="${selectedGroup && choice.id === selection.choice.id}" aria-pressed="${selectedGroup && choice.id === selection.choice.id}" data-followup-choice-field="task_subtype" data-followup-choice-value="${escape(choice.label)}" data-followup-choice-id="${escape(choice.id)}" data-task-type="${escape(choice.taskType)}" data-task-subtype="${escape(choice.subtype)}" data-task-channel="${escape(choice.channel || '')}"><span class="followup-choice-icon" aria-hidden="true">${choice.icon}</span><strong>${escape(choice.label)}</strong><small>${escape(choice.description)}</small></button>`).join('');
    const results = group.choices.map(choice => `<div class="followup-workflow-fields" data-followup-result-set="${escape(choice.id)}" ${selectedGroup && choice.id === selection.choice.id ? '' : 'hidden'}><span class="followup-section-label">${escape(choice.label)} result</span><div class="followup-choice-chips" role="radiogroup" aria-label="${escape(choice.label)} result">${selectableOutcomes(choice, selection.allowTerminalOutcome).map(outcome => { const selected = selectedGroup && choice.id === selection.choice.id && outcome === selection.outcome; return `<button type="button" class="followup-choice-chip ${selected ? 'is-selected' : ''} ${outcome === 'Not Interested' ? 'is-terminal' : ''}" role="radio" aria-checked="${selected}" aria-pressed="${selected}" data-followup-choice-field="task_outcome" data-followup-choice-value="${escape(outcome)}">${escape(outcome)}</button>`; }).join('')}</div></div>`).join('');
    return `<section class="followup-workflow-panel" data-followup-workflow-panel="${escape(group.key)}" ${selectedGroup ? '' : 'hidden'}><span class="followup-section-label" data-followup-choice-heading>${escape(selectedGroup ? selection.choice.label : group.choices[0].label)}</span><div class="followup-choice-grid ${group.choices.length > 2 ? 'is-three-column' : ''}" role="radiogroup" aria-label="${escape(group.label)} action">${cards}</div>${results}</section>`;
  }

  function taskFields({ taskType = 'Follow-ups', taskSubtype = '', taskChannel = '', taskOutcome = '', allowTerminalOutcome = true } = {}) {
    const selection = workflowSelection(taskType, taskSubtype, taskChannel, taskOutcome, { allowTerminalOutcome });
    const groups = workflowGroups();
    const messageSelected = selection.group.key === 'Message';
    return `<div class="followup-task-fields followup-workflow-fields" data-followup-task-fields>${hiddenTaskInputs(selection)}
      <div class="followup-workflow-tabs is-four-column" role="radiogroup" aria-label="Activity type">${groups.map(group => { const selected = group.key === selection.group.key; return `<button type="button" class="followup-workflow-tab ${selected ? 'is-selected' : ''}" role="radio" aria-checked="${selected}" aria-pressed="${selected}" data-followup-workflow-type="${escape(group.key)}"><span aria-hidden="true">${group.icon}</span><strong>${escape(group.label)}</strong></button>`; }).join('')}</div>
      ${groups.map(group => workflowPanel(group, selection)).join('')}
      <div class="followup-message-format" data-followup-message-format ${messageSelected ? '' : 'hidden'}>
        <span class="followup-section-label">Saved message format</span>
        <p data-followup-message-prefix>${escape(selectionRemark(selection))}</p>
        <small>The CRM stores this system line followed by a separate Sales Remarks line.</small>
      </div>
    </div>`;
  }
  function noteEditor({ taskType = 'Follow-ups', taskSubtype = '', taskChannel = '', taskOutcome = '', note = '', recent = false, autoRemark = '', allowTerminalOutcome = true } = {}) {
    const selection = workflowSelection(taskType, taskSubtype, taskChannel, taskOutcome, { allowTerminalOutcome });
    const messageSelected = selection.group.key === 'Message';
    const value = messageSelected ? messageFormat().extractSalesRemarks?.(note) ?? note : note;
    const label = messageSelected ? 'Sales Remarks' : 'Notes / Remarks';
    const placeholder = messageSelected ? 'Add the salesperson remarks for this message...' : recent ? 'Add or edit the recent task remarks...' : 'Add details about this task...';
    const automatic = !messageSelected && autoRemark ? ` data-followup-auto-remark="${escape(autoRemark)}"` : '';
    return `<div class="form-field followup-note-editor" data-followup-note-editor><label><span data-followup-note-label>${label}</span><textarea name="note" rows="4" maxlength="2000" ${messageSelected ? '' : 'required'} placeholder="${escape(placeholder)}" data-followup-note-mode="${messageSelected ? 'message' : 'task'}"${automatic}>${escape(value)}</textarea></label></div>`;
  }
  function normalizeTaskNote(form, rawNote = '') {
    const context = {
      task_type: form?.querySelector('[data-followup-task-type]')?.value || '',
      task_subtype: form?.querySelector('[data-followup-task-subtype]')?.value || '',
      task_channel: form?.querySelector('[data-followup-task-channel]')?.value || '',
      task_outcome: form?.querySelector('[data-followup-task-outcome]')?.value || ''
    };
    return messageFormat().normalizeTaskNote?.(context, rawNote) ?? String(rawNote || '').trim();
  }
  function setScheduleFields(form, date, time) {
    const dateInput = form?.querySelector('[name="next_due_date"]');
    const timeInput = form?.querySelector('[name="next_due_time"]');
    if (dateInput) dateInput.value = date;
    if (timeInput) timeInput.value = time;
  }
  function fields({ contacted = false, callNote = false, closed = false } = {}) {
    if(closed) return noteFields() + '<input type="hidden" name="next_followup_days" value="none" /><input type="hidden" name="customer_contacted" value="false" /><p class="form-hint">This opportunity is Not Interested. Notes and history remain available. Choose an active status to reactivate it before scheduling a new follow-up.</p>';
    return `<div class="form-field"><label>${callNote ? 'Call note / customer response' : 'Note'}<textarea name="note" rows="4" maxlength="2000" required placeholder="What did the customer say? What happens next?"></textarea></label></div>${noteTemplateMarkup()}
      ${contacted ? '<input type="hidden" name="customer_contacted" value="true" />' : '<div class="form-field"><label>Activity type<select name="customer_contacted"><option value="false">Internal note</option><option value="true">Customer contacted</option></select></label></div>'}
      <div class="form-grid"><div class="form-field"><label>Next contact<select name="next_followup_days" data-next-contact><option value="today">Later today</option><option value="1">Tomorrow</option><option value="2" selected>In 2 days</option><option value="3">In 3 days</option><option value="5">In 5 days</option><option value="7">In 7 days</option><option value="10">In 10 days</option><option value="custom">Choose a date</option><option value="none">No next follow-up</option></select></label></div>
      <div class="form-field" data-next-contact-time><label>Time (Pakistan)<input name="next_due_time" type="time" value="10:00" required /></label></div>
      <div class="form-field" data-next-contact-date hidden><label>Next contact date<input name="next_due_date" type="date" disabled /></label></div></div>
      ${contacted ? '' : '<p class="form-hint">An internal note defers the overdue reminder. Choose Customer contacted to record the call and set the next contact.</p>'}`;
  }
  function activity(item, { dateTimeOnly = false } = {}) {
    const description = item.last_activity_description || item.last_activity || 'No activity yet';
    const instant = item.last_activity_at ? new Date(item.last_activity_at) : null;
    const time = instant && Number.isFinite(instant.getTime()) ? (window.AureumPreferences?.formatDateTime ? window.AureumPreferences.formatDateTime(instant) : instant.toLocaleString('en-US',{timeZone:'Asia/Karachi',dateStyle: dateTimeOnly ? 'medium' : 'medium',timeStyle:'short',hour12:true})) : '';
    if (dateTimeOnly) return time ? `<time datetime="${escape(instant.toISOString())}">${escape(time)}</time>` : '—';
    return `<div class="followup-latest-response">${escape(description)}</div><div class="person-meta">${escape([item.last_activity_by,time].filter(Boolean).join(' | '))}</div>`;
  }
  function noteFields() {
    return `<div class="form-field"><label>Note<textarea name="note" rows="4" maxlength="2000" required placeholder="Add a useful detail about this customer."></textarea></label></div>${noteTemplateMarkup()}<input type="hidden" name="customer_contacted" value="false" /><input type="hidden" name="next_followup_days" value="none" />`;
  }
  function scheduleFields({ dueDate = '', dueTime = '10:00', minDate = '', tag = 'Follow-up', selectedTags, taskType = 'Follow-ups', taskSubtype = '', taskChannel = '', taskOutcome = '', note = '' } = {}) {
    const terminalTags = new Set(['Closed Won', 'Not Interested', 'Invalid']);
    const tags = (window.AureumCRMStatusTags?.tagValues || window.AureumCustomerConstants?.tags || window.AureumLeadConstants?.tags || ["New","Contacted","Qualified","Cold","Follow-up","Visit Scheduled","Negotiation","Closed Won","No Response","Not Interested","Invalid"])
      .filter(value => !terminalTags.has(value));
    const selected = (Array.isArray(selectedTags) ? selectedTags : [tag]).filter(value => tags.includes(value));
    if (!selected.length) selected.push('Follow-up');
    const selection = workflowSelection(taskType, taskSubtype, taskChannel, taskOutcome, { allowTerminalOutcome: false });
    const baseRemark = selectionRemark(selection);
    const initialNote = note || (baseRemark ? `${baseRemark}\nSales Remarks:` : 'Sales Remarks:');
    return `${taskFields({ taskType, taskSubtype, taskChannel, taskOutcome, allowTerminalOutcome: false })}${noteEditor({ taskType, taskSubtype, taskChannel, taskOutcome, note: initialNote, autoRemark: initialNote, allowTerminalOutcome: false })}
      <input type="hidden" name="customer_contacted" value="true" /><input type="hidden" name="next_followup_days" value="custom" />
      <div class="followup-quick-schedule" aria-label="Quick follow-up time"><button type="button" class="table-action" data-followup-quick="30">In 30 minutes</button><button type="button" class="table-action" data-followup-quick="60">In 1 hour</button><button type="button" class="table-action" data-followup-quick="today">Later today</button><button type="button" class="table-action" data-followup-quick="tomorrow">Tomorrow</button></div>
      <div class="form-grid"><div class="form-field"><label>Next contact date<input name="next_due_date" type="date" value="${escape(dueDate)}" min="${escape(minDate)}" required /></label></div>
      <div class="form-field"><label>Time (Pakistan)<input name="next_due_time" type="time" value="${escape(dueTime)}" required /></label></div></div>
      <div class="form-field followup-status-tag-field"><span class="followup-status-tag-label">Status tags</span><select name="followup_tag" class="tag-multi-select" multiple required hidden aria-hidden="true">${tags.map(value => `<option value="${escape(value)}" ${selected.includes(value) ? 'selected' : ''}>${escape(value)}</option>`).join('')}</select><div class="followup-choice-chips" role="group" aria-label="Status tags">${tags.map(value => `<button type="button" class="followup-choice-chip ${selected.includes(value) ? 'is-selected' : ''} ${value === 'Not Interested' ? 'is-terminal' : ''}" aria-pressed="${selected.includes(value)}" data-followup-status-tag="${escape(value)}">${escape(value)}</button>`).join('')}</div><small class="form-hint">Choose one or more status tags.</small></div>`;
  }

  const workflowGroup = key => workflowGroups().find(group => group.key === key) || workflowGroups().find(group => group.key === 'Follow-up');
  const choiceFor = (group, choiceId) => group.choices.find(choice => choice.id === choiceId) || group.choices[0];
  const setPressed = (element, selected) => {
    element.classList.toggle('is-selected', selected);
    element.setAttribute('aria-pressed', String(selected));
    if (element.getAttribute('role') === 'radio') element.setAttribute('aria-checked', String(selected));
  };
  function syncStatusTagButtons(form) {
    const select = form?.querySelector('select[name="followup_tag"]');
    if (!select) return;
    const selected = new Set(Array.from(select.options).filter(option => option.selected).map(option => option.value));
    form.querySelectorAll('[data-followup-status-tag]').forEach(button => setPressed(button, selected.has(button.dataset.followupStatusTag)));
  }
  function syncTerminalStatusTag(form, outcome) {
    const select = form?.querySelector('select[name="followup_tag"]');
    if (!select) return;
    const terminal = outcome === 'Not Interested';
    const hasTerminal = Array.from(select.options).some(option => option.value === 'Not Interested' && option.selected);
    if (!terminal && !hasTerminal) return;
    Array.from(select.options).forEach(option => {
      if (terminal) option.selected = option.value === 'Not Interested';
      else if (option.value === 'Not Interested') option.selected = false;
    });
    if (!terminal && !Array.from(select.options).some(option => option.selected)) {
      const fallback = Array.from(select.options).find(option => option.value === 'Follow-up') || select.options[0];
      if (fallback) fallback.selected = true;
    }
    syncStatusTagButtons(form);
  }
  function applyBaseRemark(form, choice, outcome) {
    const textarea = form?.querySelector('textarea[name="note"]');
    const baseText = selectionRemark({ choice, outcome });
    if (!textarea || !baseText) return;
    const label = form.querySelector('[data-followup-note-label]');
    const messagePreview = form.querySelector('[data-followup-message-format]');
    const messagePrefix = form.querySelector('[data-followup-message-prefix]');
    if (choice.taskType === 'Message') {
      textarea.value = messageFormat().extractSalesRemarks?.(textarea.value) ?? textarea.value;
      textarea.dataset.followupNoteMode = 'message';
      textarea.placeholder = 'Add the salesperson remarks for this message...';
      textarea.required = false;
      if (label) label.textContent = 'Sales Remarks';
      if (messagePreview) messagePreview.hidden = false;
      if (messagePrefix) messagePrefix.textContent = baseText;
      return;
    }
    const previousMode = textarea.dataset.followupNoteMode;
    const previous = textarea.dataset.followupAutoRemark || '';
    const current = textarea.value.trim();
    const structured = previousMode === 'message' || /(?:^|\n)Sales?\s+Remarks\s*:/i.test(current) || current === previous.trim();
    const remarks = structured ? (messageFormat().extractSalesRemarks?.(current) ?? '') : '';
    const automatic = `${baseText}\nSales Remarks:${remarks ? ` ${remarks}` : ''}`;
    textarea.dataset.followupNoteMode = 'task';
    textarea.placeholder = 'Add details about this task...';
    textarea.required = true;
    if (label) label.textContent = 'Notes / Remarks';
    if (messagePreview) messagePreview.hidden = true;
    if (!current || structured) {
      textarea.value = automatic;
      textarea.dataset.followupAutoRemark = automatic;
      textarea.dataset.followupTemplate = '';
    }
  }
  function selectWorkflow(form, groupKey, choiceId, requestedOutcome, { applyRemark = false } = {}) {
    const root = form?.querySelector('[data-followup-task-fields]');
    if (!root) return;
    const group = workflowGroup(groupKey);
    const choice = choiceFor(group, choiceId);
    const outcome = exactChoice(choice.outcomes, requestedOutcome) || choice.outcomes[0] || '';
    root.querySelectorAll('[data-followup-workflow-type]').forEach(button => setPressed(button, button.dataset.followupWorkflowType === group.key));
    root.querySelectorAll('[data-followup-workflow-panel]').forEach(panel => {
      const activePanel = panel.dataset.followupWorkflowPanel === group.key;
      panel.hidden = !activePanel;
      if (!activePanel) return;
      const heading = panel.querySelector('[data-followup-choice-heading]');
      if (heading) heading.textContent = choice.label;
      panel.querySelectorAll('[data-followup-choice-id]').forEach(button => setPressed(button, button.dataset.followupChoiceId === choice.id));
      panel.querySelectorAll('[data-followup-result-set]').forEach(resultSet => {
        const activeResult = resultSet.dataset.followupResultSet === choice.id;
        resultSet.hidden = !activeResult;
        resultSet.querySelectorAll('[data-followup-choice-field="task_outcome"]').forEach(button => setPressed(button, activeResult && button.dataset.followupChoiceValue === outcome));
      });
    });
    const values = {
      '[data-followup-task-type]': choice.taskType,
      '[data-followup-task-subtype]': choice.subtype,
      '[data-followup-task-channel]': choice.channel || '',
      '[data-followup-task-outcome]': outcome,
      '[data-followup-legacy-type]': legacyType(choice.taskType, choice.channel || ''),
      '[data-followup-legacy-follow-up-type]': legacyType(choice.taskType, choice.channel || '')
    };
    Object.entries(values).forEach(([selector, value]) => { const field = root.querySelector(selector); if (field) field.value = value; });
    const heading = form.closest?.('.followup-task-panel')?.querySelector('[data-followup-task-heading]');
    if (heading) heading.textContent = choice.taskType;
    syncTerminalStatusTag(form, outcome);
    if (applyRemark) applyBaseRemark(form, choice, outcome);
  }
  document.addEventListener('change', event => {
    if (!event.target.matches('[data-next-contact]')) return;
    const form=event.target.closest('form');const custom=event.target.value==='custom';const none=event.target.value==='none';
    const date=form.querySelector('[data-next-contact-date]');const time=form.querySelector('[data-next-contact-time]');
    date.hidden=!custom;date.querySelector('input').disabled=!custom;date.querySelector('input').required=custom;
    time.hidden=none;time.querySelector('input').disabled=none;time.querySelector('input').required=!none;
    if (event.target.value === 'today') {
      const next = roundedFutureParts(60);
      const today = window.AureumFollowUpDateUtils.todayInTimezone();
      if (next.date !== today) {
        event.target.value = '1';
        window.showToast?.('Today has ended in Pakistan time. Tomorrow was selected instead.');
      } else if (time.querySelector('input')) time.querySelector('input').value = next.time;
    }
  });
  document.addEventListener('click', event => {
    const workflowTab = event.target.closest('[data-followup-workflow-type]');
    if (workflowTab) {
      const form = workflowTab.closest('form');
      const group = workflowGroup(workflowTab.dataset.followupWorkflowType);
      const choice = group.choices[0];
      selectWorkflow(form, group.key, choice.id, choice.outcomes[0], { applyRemark: true });
      return;
    }
    const choiceButton = event.target.closest('[data-followup-choice-id]');
    if (choiceButton) {
      const form = choiceButton.closest('form');
      const panel = choiceButton.closest('[data-followup-workflow-panel]');
      const group = workflowGroup(panel?.dataset.followupWorkflowPanel);
      const choice = choiceFor(group, choiceButton.dataset.followupChoiceId);
      selectWorkflow(form, group.key, choice.id, choice.outcomes[0], { applyRemark: true });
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
    const statusTagButton = event.target.closest('[data-followup-status-tag]');
    if (statusTagButton) {
      const form = statusTagButton.closest('form');
      const select = form?.querySelector('select[name="followup_tag"]');
      const option = select ? Array.from(select.options).find(item => item.value === statusTagButton.dataset.followupStatusTag) : null;
      if (!option) return;
      const selectedCount = Array.from(select.options).filter(item => item.selected).length;
      if (option.selected && selectedCount === 1) {
        window.showToast?.('Keep at least one status tag selected.');
        return;
      }
      if (option.value === 'Not Interested' && !option.selected) Array.from(select.options).forEach(item => { item.selected = false; });
      option.selected = !option.selected;
      if (option.value !== 'Not Interested' && option.selected) {
        const terminal = Array.from(select.options).find(item => item.value === 'Not Interested');
        if (terminal) terminal.selected = false;
      }
      syncStatusTagButtons(form);
      return;
    }
    const templateButton = event.target.closest('[data-followup-note-template]');
    if (templateButton) {
      const form = templateButton.closest('form');
      const textarea = form?.querySelector('textarea[name="note"]');
      const channelName = templateButton.dataset.followupNoteTemplate || '';
      const template = templateButton.dataset.template || followUpConstants().noteTemplates?.[channelName] || '';
      if (!textarea || !template) return;
      const priorTemplate = textarea.dataset.followupTemplate || '';
      if (textarea.value.trim() && textarea.value !== priorTemplate) {
        window.showToast?.('Your existing remarks were kept. Clear them before applying a template.');
        return;
      }
      const messageGroup = workflowGroup('Message');
      const choice = messageGroup.choices.find(item => item.channel === channelName) || messageGroup.choices[0];
      selectWorkflow(form, messageGroup.key, choice.id, choice.outcomes[0]);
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
      next = scheduleParts(new Date(Date.now() + 24 * 60 * 60000));
      next.time = '10:00';
    } else if (button.dataset.followupQuick === 'today') {
      next = roundedFutureParts(120);
      if (next.date !== today) {
        window.showToast?.('There is not enough time remaining today. Choose tomorrow or another date.');
        return;
      }
    } else next = roundedFutureParts(Number(button.dataset.followupQuick) || 60);
    setScheduleFields(form, next.date, next.time);
    form?.querySelectorAll('[data-followup-quick]').forEach(item => item.classList.toggle('is-selected', item === button));
  });
  window.AureumFollowUpNoteUI={fields,activity,noteFields,scheduleFields,taskFields,noteEditor,normalizeTaskNote,legacyType};
}());
