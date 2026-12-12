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

  function taskFields({ taskType = 'Follow-ups', taskSubtype = '', taskChannel = '', taskOutcome = '', managerRemarks = '', canEditManagerRemarks = false } = {}) {
    const definition = taskDefinition(taskType);
    const subtype = (definition.subtypes || []).includes(taskSubtype) ? taskSubtype : (definition.subtypes?.[0] || definition.label);
    const channel = taskType === 'Message' ? (taskChannel || ((definition.channels || []).includes(subtype) ? subtype : 'WhatsApp')) : '';
    const outcome = taskOutcome || (taskType === 'Call' ? subtype : '');
    const apiType = legacyType(taskType, channel);
    const templates = followUpConstants().noteTemplates || {};
    return `<div class="followup-task-fields" data-followup-task-fields>
      <div class="form-grid"><div class="form-field"><label>Task type<select name="task_type" data-followup-task-type required>${options(taskDefinitions().map(item => item.label), taskType)}</select></label></div>
      <div class="form-field"><label>Task subtype<select name="task_subtype" data-followup-task-subtype required>${options(definition.subtypes || [definition.label], subtype)}</select></label></div></div>
      <div class="form-grid"><div class="form-field" data-followup-task-channel-field ${taskType === 'Message' ? '' : 'hidden'}><label>Channel<select name="task_channel" data-followup-task-channel>${options(taskType === 'Message' ? (definition.channels || []) : [], channel, taskType === 'Message' ? '' : 'Not applicable')}</select></label></div>
      <div class="form-field"><label>Outcome<select name="task_outcome" data-followup-task-outcome>${options(definition.outcomes || [], outcome, 'Choose outcome')}</select></label></div></div>
      <input type="hidden" name="type" value="${escape(apiType)}" data-followup-legacy-type />
      <input type="hidden" name="follow_up_type" value="${escape(apiType)}" data-followup-legacy-follow-up-type />
      <div class="followup-note-templates" aria-label="Message templates">${Object.entries(templates).map(([channelName, template]) => `<button type="button" class="table-action" data-followup-note-template="${escape(channelName)}" data-template="${escape(template)}">${escape(channelName)}</button>`).join('')}</div>
      ${canEditManagerRemarks ? `<div class="form-field"><label>Manager remarks <span class="form-hint">Optional</span><textarea name="manager_remarks" rows="2" maxlength="2000" placeholder="Add manager context for this next task.">${escape(managerRemarks)}</textarea></label></div>` : managerRemarks ? `<div class="followup-manager-remarks" aria-label="Manager remarks"><strong>Manager remarks</strong><p>${escape(managerRemarks)}</p></div>` : ''}
    </div>`;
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
  function scheduleFields({ dueDate = '', dueTime = '10:00', minDate = '', tag = 'Follow-up', selectedTags, taskType = 'Follow-ups', taskSubtype = '', taskChannel = '', taskOutcome = '', managerRemarks = '', canEditManagerRemarks = false } = {}) {
    const tags = window.AureumCRMStatusTags?.tagValues || window.AureumCustomerConstants?.tags || window.AureumLeadConstants?.tags || ["New","Contacted","Qualified","Cold","Follow-up","Visit Scheduled","Negotiation","Closed Won","No Response","Not Interested","Invalid"];
    const selected = (Array.isArray(selectedTags) ? selectedTags : [tag]).filter(value => tags.includes(value));
    if (!selected.length) selected.push('Follow-up');
    return `${taskFields({ taskType, taskSubtype, taskChannel, taskOutcome, managerRemarks, canEditManagerRemarks })}<div class="form-field"><label>Sale remarks / customer response<textarea name="note" rows="4" maxlength="2000" required placeholder="What did the customer say? What happens next?"></textarea></label></div>
      <input type="hidden" name="customer_contacted" value="true" /><input type="hidden" name="next_followup_days" value="custom" />
      <div class="followup-quick-schedule" aria-label="Quick follow-up time"><button type="button" class="table-action" data-followup-quick="30">In 30 minutes</button><button type="button" class="table-action" data-followup-quick="60">In 1 hour</button><button type="button" class="table-action" data-followup-quick="today">Later today</button><button type="button" class="table-action" data-followup-quick="tomorrow">Tomorrow</button></div>
      <div class="form-grid"><div class="form-field"><label>Next contact date<input name="next_due_date" type="date" value="${escape(dueDate)}" min="${escape(minDate)}" required /></label></div>
      <div class="form-field"><label>Time (Pakistan)<input name="next_due_time" type="time" value="${escape(dueTime)}" required /></label></div></div>
      <div class="form-field"><label>Status tags<select name="followup_tag" class="tag-multi-select" multiple size="6" required aria-describedby="followup-status-tags-help">${tags.map(value => `<option value="${escape(value)}" ${selected.includes(value) ? 'selected' : ''}>${escape(value)}</option>`).join('')}</select></label><small id="followup-status-tags-help" class="form-hint">Select one or more status tags.</small></div>`;
  }
  document.addEventListener('change', event => {
    if (event.target.matches('[data-followup-task-type], [data-followup-task-subtype], [data-followup-task-channel], [data-followup-task-outcome]')) {
      const form = event.target.closest('form');
      const typeSelect = form?.querySelector('[data-followup-task-type]');
      const subtypeSelect = form?.querySelector('[data-followup-task-subtype]');
      const channelSelect = form?.querySelector('[data-followup-task-channel]');
      const channelField = form?.querySelector('[data-followup-task-channel-field]');
      const outcomeSelect = form?.querySelector('[data-followup-task-outcome]');
      const selectedType = typeSelect?.value || 'Follow-ups';
      const definition = taskDefinition(selectedType);
      if (event.target.matches('[data-followup-task-type]')) {
        if (subtypeSelect) subtypeSelect.innerHTML = options(definition.subtypes || [definition.label], definition.subtypes?.[0] || definition.label);
        const message = selectedType === 'Message';
        if (channelField) channelField.hidden = !message;
        if (channelSelect) channelSelect.innerHTML = options(message ? (definition.channels || []) : [], message ? 'WhatsApp' : '', message ? '' : 'Not applicable');
        if (outcomeSelect) outcomeSelect.innerHTML = options(definition.outcomes || [], selectedType === 'Call' ? (definition.outcomes?.[0] || '') : '', 'Choose outcome');
      }
      if (selectedType === 'Message' && event.target.matches('[data-followup-task-subtype]') && channelSelect) channelSelect.value = subtypeSelect?.value || 'WhatsApp';
      if (selectedType === 'Message' && event.target.matches('[data-followup-task-channel]') && subtypeSelect) subtypeSelect.value = channelSelect?.value || 'WhatsApp';
      if (selectedType === 'Call' && event.target.matches('[data-followup-task-subtype]') && outcomeSelect) outcomeSelect.value = subtypeSelect?.value || 'Not Answered';
      if (selectedType === 'Call' && event.target.matches('[data-followup-task-outcome]') && subtypeSelect) subtypeSelect.value = outcomeSelect?.value || 'Not Answered';
      const selectedChannel = selectedType === 'Message' ? (channelSelect?.value || 'WhatsApp') : '';
      const apiType = legacyType(selectedType, selectedChannel);
      const legacyTypeInput = form?.querySelector('[data-followup-legacy-type]');
      const legacyFollowUpTypeInput = form?.querySelector('[data-followup-legacy-follow-up-type]');
      if (legacyTypeInput) legacyTypeInput.value = apiType;
      if (legacyFollowUpTypeInput) legacyFollowUpTypeInput.value = apiType;
      return;
    }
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
      const definition = taskDefinition('Message');
      if ((definition.channels || []).includes(channelName)) {
        const typeSelect = form.querySelector('[data-followup-task-type]');
        const subtypeSelect = form.querySelector('[data-followup-task-subtype]');
        const channelSelect = form.querySelector('[data-followup-task-channel]');
        const channelField = form.querySelector('[data-followup-task-channel-field]');
        const outcomeSelect = form.querySelector('[data-followup-task-outcome]');
        const currentOutcome = (definition.outcomes || []).includes(outcomeSelect?.value) ? outcomeSelect.value : '';
        if (typeSelect) typeSelect.value = 'Message';
        if (subtypeSelect) { subtypeSelect.innerHTML = options(definition.subtypes || definition.channels || [], channelName); subtypeSelect.value = channelName; }
        if (channelField) channelField.hidden = false;
        if (channelSelect) { channelSelect.innerHTML = options(definition.channels || [], channelName); channelSelect.value = channelName; }
        if (outcomeSelect) { outcomeSelect.innerHTML = options(definition.outcomes || [], currentOutcome, 'Choose outcome'); outcomeSelect.value = currentOutcome; }
        const apiType = legacyType('Message', channelName);
        const legacyTypeInput = form.querySelector('[data-followup-legacy-type]');
        const legacyFollowUpTypeInput = form.querySelector('[data-followup-legacy-follow-up-type]');
        if (legacyTypeInput) legacyTypeInput.value = apiType;
        if (legacyFollowUpTypeInput) legacyFollowUpTypeInput.value = apiType;
      }
      textarea.value = template;
      textarea.dataset.followupTemplate = template;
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
  window.AureumFollowUpNoteUI={fields,activity,noteFields,scheduleFields,taskFields,legacyType};
}());
